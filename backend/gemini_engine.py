from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

from form_rules import ExerciseProfile, get_profile
from schemas import (
    FaultFinding,
    FormAnalysis,
    GeminiFormDraft,
    ProofComparison,
    SafetyReport,
    WatchCue,
    apply_cv_guardrails,
    clamp_watch_cue,
)

# 46-hour Files API URI reuse cache: sha256 -> (file_name, file_uri, uploaded_epoch)
_FILE_CACHE_TTL_SEC = 46 * 3600.0
_FILE_URI_CACHE: dict[str, tuple[str, str, float]] = {}

BACKEND_DIR = Path(__file__).resolve().parent


def get_configured_models() -> tuple[str, list[str]]:
    primary = os.getenv("GEMINI_MODEL", "gemini-3.8-flash").strip() or "gemini-3.8-flash"
    raw_fb = os.getenv("GEMINI_FALLBACK_MODELS", "gemini-4-hydrogen,gemini-3.5-flash-lite")
    fallbacks = [m.strip() for m in raw_fb.split(",") if m.strip() and m.strip() != primary]
    return primary, fallbacks


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(262_144):
            h.update(chunk)
    return h.hexdigest()


def build_system_instruction(profile: ExerciseProfile) -> str:
    dos_block = "\n".join(f"  - DO: {d}" for d in profile.dos)
    donts_block = "\n".join(f"  - DON'T: {d}" for d in profile.donts)
    rules_block = "\n".join(
        f"  - #{r.fault_number or '?'} {r.title} ({r.key} | planes={list(r.planes)}): "
        f"CV hint threshold [{r.threshold_label()}] | Visual cues: {r.visual_cues or 'Inspect directly across planes.'} | Cue: {r.fix_cue}"
        for r in profile.rules
    )
    return (
        "You are Spatial Spotter, the PRIMARY multimodal biomechanics judge and strength coach.\n"
        "You receive a synchronized 3 fps 2x2 video grid (FRONT / 45° High top-left, SIDE top-right, "
        "TOP / High-45 bottom-left, live CV HUD bottom-right with burned-in t= timestamps) "
        "alongside complementary MediaPipe CV telemetry.\n\n"
        "ROLE HIERARCHY — GEMINI IS PRIMARY, CV IS COMPLEMENTARY:\n"
        "1. FINAL FORM VERDICT: Your direct visual inspection of the lifter's real body, dumbbells/bar, "
        "bench pad, and movement across FRONT, SIDE, and TOP cameras is the PRIMARY source of truth for "
        "form faults, severities ('green'/'amber'/'red'), and overall_score.\n"
        "2. FACT-CHECK & VET THE PLOTTED CV SKELETON LINES: Look closely at the colored skeleton joint lines "
        "drawn over the lifter in the video AND the CV `tracking_quality` / `occluded_joints` metadata:\n"
        "   - Check whether the plotted shoulder, elbow, wrist, hip, and knee lines actually sit on the lifter's real anatomy.\n"
        "   - If CV flagged a fault ONLY because a joint drifted onto a dumbbell, bench upright, shadow, or an occluded far-side limb, "
        "DISMISS/OMIT that false-positive fault from `findings` and explain what you overruled in `cv_vetting_notes`.\n"
        "   - If the plotted CV skeleton cleanly tracks the real limbs, verify and adopt CV's precise degree/percentage measurements as supporting evidence.\n"
        "   - ALWAYS catch visually obvious faults CV missed (e.g. bench daylight gap #1, wrists bent back #15, dumbbell clash #13, head craning #10, trap shrugging #11) "
        "citing the exact burned-in `t=` timestamp and camera planes.\n"
        "3. Populate `cv_tracking_confidence` ('high', 'medium', or 'low') and a crisp 1-2 sentence `cv_vetting_notes` summarizing your audit of the CV joint lines.\n"
        "4. Keep `next_set_watch_cue` ultra-concise for a Pixel Watch screen: headline <= 4 words, cue_text <= 12 words.\n\n"
        f"ACTIVE EXERCISE PROFILE: {profile.display_name}\n"
        f"DO'S:\n{dos_block}\n"
        f"DON'TS:\n{donts_block}\n"
        f"15-FAULT VISUAL RUBRIC & COMPLEMENTARY CV HINTS:\n{rules_block}\n"
    )


def _build_user_prompt(
    telemetry: dict[str, Any],
    plan_target: Optional[dict[str, Any]],
    prior_set: Optional[dict[str, Any]],
) -> str:
    plan_str = json.dumps(plan_target, ensure_ascii=False) if plan_target else "No preset plan row"
    prior_str = (
        json.dumps(
            {
                "set_number": prior_set.get("set_number"),
                "overall_score": prior_set.get("overall_score"),
                "rep_count": prior_set.get("rep_count"),
                "summary_text": prior_set.get("summary_text"),
                "watch_cue_given": prior_set.get("next_set_watch_cue"),
            },
            ensure_ascii=False,
        )
        if prior_set
        else "None (first set of session)"
    )
    compact_tel = {
        "set_number": telemetry.get("set_number"),
        "detected_lift": telemetry.get("detected_lift"),
        "cv_rep_count": telemetry.get("rep_count"),
        "duration_sec": telemetry.get("duration_sec"),
        "cv_preliminary_score": telemetry.get("overall_score"),
        "sync": telemetry.get("sync"),
        "tracking_quality": telemetry.get("tracking_quality"),
        "reps": telemetry.get("reps"),
        "cv_candidate_findings_to_vet": telemetry.get("findings"),
        "safety": telemetry.get("safety"),
    }
    return (
        f"WORKOUT PLAN TARGET: {plan_str}\n"
        f"PRIOR SET SUMMARY: {prior_str}\n"
        f"COMPLEMENTARY CV TELEMETRY & CANDIDATE FAULTS (FACT-CHECK AGAINST VIDEO):\n{json.dumps(compact_tel, ensure_ascii=False)}\n\n"
        "Step 1: Watch the synchronized 2x2 video grid and inspect the plotted CV joint lines against the lifter's actual limbs across FRONT, SIDE, and TOP views.\n"
        "Step 2: Vet each CV candidate finding—keep and cite exact metrics where skeleton lines align cleanly, reject any false positives caused by occlusion or tracking drift, and add any visual faults CV missed (especially bench gap, wrists bent back, dumbbell clash, neck/trap posture).\n"
        "Step 3: Compare Set N vs Set N-1 if a prior set exists, explain your skeleton audit in `cv_vetting_notes`, and output strict JSON matching the schema."
    )


def build_cv_only_analysis(
    telemetry: dict[str, Any],
    set_number: int = 1,
    target_reps: Optional[int] = None,
    prior_set: Optional[dict[str, Any]] = None,
) -> FormAnalysis:
    """
    Tier 4 Deterministic Fallback: constructs a complete, high-precision FormAnalysis
    solely from cv_engine + form_rules truth when Gemini is unavailable or times out.
    """
    lift_key = telemetry.get("detected_lift", "ohp")
    profile = get_profile(lift_key)
    rep_count = int(telemetry.get("rep_count", 0))
    score = int(telemetry.get("overall_score", 0))
    findings = [FaultFinding.model_validate(f) for f in telemetry.get("findings", [])]
    safety = SafetyReport.model_validate(telemetry.get("safety", {}))
    watch_cue = clamp_watch_cue(
        WatchCue.model_validate(
            telemetry.get(
                "next_set_watch_cue",
                {"headline": "Brace & stack", "cue_text": "Keep ribs down and press evenly.", "priority": "info"},
            )
        )
    )
    proof_raw = telemetry.get("proof_comparison")
    proof = ProofComparison.model_validate(proof_raw) if proof_raw else None

    red_amber = [f for f in findings if f.severity in ("red", "amber")]
    if rep_count == 0:
        summary = (
            f"No full bottom-to-lockout {profile.display_name} reps were detected. "
            "Ensure your full upper body and arms stay visible inside the camera frame."
        )
    elif red_amber:
        top_titles = ", ".join(f"{f.title} ({f.measured_value})" for f in red_amber[:2])
        summary = (
            f"Completed {rep_count}"
            + (f"/{target_reps}" if target_reps else "")
            + f" reps of {profile.display_name} (score {score}/100). "
            f"Key areas to clean up next set: {top_titles}."
        )
    else:
        summary = (
            f"Crisp set of {rep_count}"
            + (f"/{target_reps}" if target_reps else "")
            + f" reps on {profile.display_name} ({score}/100)—stacked joints, controlled speed, and clean lockout."
        )

    vs_prev = telemetry.get("vs_previous_set")
    if not vs_prev and prior_set and prior_set.get("overall_score") is not None:
        prev_sc = int(prior_set["overall_score"])
        prev_n = int(prior_set.get("set_number", max(1, set_number - 1)))
        diff = score - prev_sc
        sign = f"+{diff}" if diff >= 0 else str(diff)
        vs_prev = f"Set {set_number} vs Set {prev_n}: {score}/100 ({sign} pts vs Set {prev_n})."

    tq = telemetry.get("tracking_quality") or {}
    occluded_all = [
        f"{ang}:{','.join(meta.get('occluded_joints', []))}"
        for ang, meta in tq.items()
        if meta.get("occluded_joints")
    ]
    cv_conf = "medium" if occluded_all else "high"
    vetting_note = (
        f"Offline CV-only fallback (Gemini visual vetting unavailable). Occluded joints noted: {'; '.join(occluded_all)}."
        if occluded_all
        else "Offline CV-only fallback (Gemini visual vetting unavailable); skeleton visibility was clean across views."
    )

    raw_analysis = FormAnalysis(
        set_number=set_number,
        detected_lift=lift_key,  # type: ignore[arg-type]
        detected_equipment=telemetry.get("default_equipment", profile.default_equipment),
        rep_count=rep_count,
        target_reps=target_reps if target_reps is not None else telemetry.get("target_reps"),
        overall_score=score,
        summary_text=summary,
        vs_previous_set=vs_prev,
        cv_tracking_confidence=cv_conf,  # type: ignore[arg-type]
        cv_vetting_notes=vetting_note,
        findings=findings,
        safety=safety,
        next_set_watch_cue=watch_cue,
        proof_comparison=proof,
        dos=list(profile.dos),
        donts=list(profile.donts),
        analysis_source="cv_only",
        model_used="cv-deterministic",
    )
    return apply_cv_guardrails(
        raw_analysis, telemetry, duration_sec=float(telemetry.get("duration_sec", 0.0))
    )


async def _get_or_upload_grid_video(client: Any, grid_video_path: Path) -> str:
    """Upload 2x2 grid MP4 via Gemini Files API or reuse active URI cached up to 46h."""
    digest = _sha256_file(grid_video_path)
    now = time.time()
    cached = _FILE_URI_CACHE.get(digest)
    if cached and (now - cached[2]) < _FILE_CACHE_TTL_SEC:
        return cached[1]

    uploaded = await client.aio.files.upload(
        file=str(grid_video_path),
        config={"mime_type": "video/mp4", "display_name": f"spotter_grid_{digest[:10]}"},
    )
    # Wait until file finishes server-side video state transition -> ACTIVE
    for _ in range(24):
        state_name = getattr(getattr(uploaded, "state", None), "name", None) or str(
            getattr(uploaded, "state", "ACTIVE")
        )
        if "ACTIVE" in state_name.upper():
            break
        if "FAILED" in state_name.upper():
            raise RuntimeError(f"Gemini Files API processing failed for {grid_video_path.name}")
        await asyncio.sleep(1.2)
        uploaded = await client.aio.files.get(name=uploaded.name)

    uri = str(uploaded.uri)
    _FILE_URI_CACHE[digest] = (str(uploaded.name), uri, time.time())
    return uri


async def _call_gemini_interaction_once(
    api_key: str,
    model_name: str,
    grid_video_path: Path,
    telemetry: dict[str, Any],
    plan_target: Optional[dict[str, Any]],
    prior_set: Optional[dict[str, Any]],
    previous_interaction_id: Optional[str],
    timeout_sec: float,
) -> tuple[FormAnalysis, Optional[str]]:
    from google import genai
    from google.genai import types

    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )

    profile = get_profile(telemetry.get("detected_lift", "ohp"))
    sys_inst = build_system_instruction(profile)
    prompt_txt = _build_user_prompt(telemetry, plan_target, prior_set)

    async def _execute() -> tuple[FormAnalysis, Optional[str]]:
        video_uri = await _get_or_upload_grid_video(client, grid_video_path)
        kwargs: dict[str, Any] = {
            "model": model_name,
            "system_instruction": sys_inst,
            "input": [
                {
                    "type": "video",
                    "uri": video_uri,
                    "mime_type": "video/mp4",
                    "processing": {"type": "static", "fps": 3.0},
                },
                {
                    "type": "text",
                    "text": prompt_txt,
                },
            ],
            "response_format": {
                "type": "text",
                "mime_type": "application/json",
                "schema": GeminiFormDraft.model_json_schema(),
            },
        }
        if previous_interaction_id:
            kwargs["previous_interaction_id"] = previous_interaction_id

        interaction = await client.aio.interactions.create(**kwargs)
        raw_json = getattr(interaction, "output_text", None)
        if not raw_json:
            raise RuntimeError(f"Empty output_text from Gemini model {model_name}")

        draft = GeminiFormDraft.model_validate_json(raw_json)
        cv_safety = SafetyReport.model_validate(telemetry.get("safety", {}))
        if draft.safety_summary:
            cv_safety.summary = draft.safety_summary

        merged = FormAnalysis(
            set_number=int(telemetry.get("set_number", 1)),
            detected_lift=draft.detected_lift,
            detected_equipment=draft.detected_equipment,
            rep_count=(
                draft.rep_count
                if draft.rep_count is not None
                else int(telemetry.get("rep_count", 0))
            ),
            target_reps=(
                int(plan_target["reps"])
                if plan_target and str(plan_target.get("reps", "")).isdigit()
                else telemetry.get("target_reps")
            ),
            overall_score=draft.overall_score,
            summary_text=draft.summary_text,
            vs_previous_set=draft.vs_previous_set or telemetry.get("vs_previous_set"),
            cv_tracking_confidence=draft.cv_tracking_confidence,
            cv_vetting_notes=draft.cv_vetting_notes,
            findings=draft.findings,
            safety=cv_safety,
            next_set_watch_cue=draft.next_set_watch_cue,
            dos=list(profile.dos),
            donts=list(profile.donts),
            model_used=model_name,
        )
        guarded = apply_cv_guardrails(
            merged, telemetry, duration_sec=float(telemetry.get("duration_sec", 0.0))
        )
        return guarded, getattr(interaction, "id", None)

    return await asyncio.wait_for(_execute(), timeout=timeout_sec)


async def run_grounded_gemini_analysis(
    grid_video_path: Path,
    telemetry: dict[str, Any],
    set_number: int = 1,
    plan_target: Optional[dict[str, Any]] = None,
    prior_set: Optional[dict[str, Any]] = None,
    previous_interaction_id: Optional[str] = None,
    golden_set_id: Optional[int] = None,
    progress_cb: Optional[Callable[[str], None]] = None,
) -> tuple[FormAnalysis, Optional[str]]:
    """
    4-Tier Safety Net:
      Tier 1: Primary GEMINI_MODEL (60s timeout, attempts=1)
      Tier 2: GEMINI_FALLBACK_MODELS (35s timeout each, attempts=1)
      Tier 3: Saved golden-set cached answer (assets/golden_cache/golden_set_{1|2}.json)
      Tier 4: Deterministic CV-only coaching report
    """
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    primary_model, fallback_models = get_configured_models()
    target_reps: Optional[int] = None
    if plan_target and str(plan_target.get("reps", "")).strip().isdigit():
        target_reps = int(str(plan_target["reps"]).strip())
    elif telemetry.get("target_reps") is not None:
        target_reps = int(telemetry["target_reps"])

    last_gemini_err: Optional[str] = None
    if api_key and grid_video_path.exists():
        # Tier 1: Primary model (60s)
        if progress_cb:
            progress_cb(f"Running Gemini primary visual audit on {primary_model} (3 fps 2x2 grid)...")
        try:
            res, new_ix_id = await _call_gemini_interaction_once(
                api_key=api_key,
                model_name=primary_model,
                grid_video_path=grid_video_path,
                telemetry=telemetry,
                plan_target=plan_target,
                prior_set=prior_set,
                previous_interaction_id=previous_interaction_id,
                timeout_sec=60.0,
            )
            return res.model_copy(update={"analysis_source": "gemini_primary"}), new_ix_id
        except Exception as exc:
            last_gemini_err = f"{primary_model}: {type(exc).__name__}: {str(exc)[:180]}"
            logger.warning("[gemini_engine] Tier 1 primary failed: %s", last_gemini_err)
            if progress_cb:
                progress_cb(f"Primary model {primary_model} unavailable ({type(exc).__name__}); trying fallbacks...")

        # Tier 2: Fallback models (35s each)
        for fb_model in fallback_models:
            if progress_cb:
                progress_cb(f"Retrying multimodal analysis on fallback {fb_model} (35s cap)...")
            try:
                res, new_ix_id = await _call_gemini_interaction_once(
                    api_key=api_key,
                    model_name=fb_model,
                    grid_video_path=grid_video_path,
                    telemetry=telemetry,
                    plan_target=plan_target,
                    prior_set=prior_set,
                    previous_interaction_id=previous_interaction_id,
                    timeout_sec=35.0,
                )
                return res.model_copy(update={"analysis_source": "gemini_fallback"}), new_ix_id
            except Exception as exc:
                last_gemini_err = f"{fb_model}: {type(exc).__name__}: {str(exc)[:180]}"
                logger.warning("[gemini_engine] Tier 2 fallback failed: %s", last_gemini_err)
                continue

    # Tier 3: Golden-set cached response
    if golden_set_id in (1, 2):
        cache_file = BACKEND_DIR / "assets" / "golden_cache" / f"golden_set_{golden_set_id}.json"
        if cache_file.exists():
            if progress_cb:
                progress_cb(f"Loaded verified golden cache for Golden Set {golden_set_id}.")
            cached_data = json.loads(cache_file.read_text(encoding="utf-8"))
            cached_form = FormAnalysis.model_validate(cached_data).model_copy(
                update={"set_number": set_number, "analysis_source": "golden_cache"}
            )
            guarded = apply_cv_guardrails(
                cached_form, telemetry, duration_sec=float(telemetry.get("duration_sec", 0.0))
            )
            return guarded, previous_interaction_id

    # Tier 4: Deterministic CV-only report
    if progress_cb:
        progress_cb("Generating deterministic CV biomechanics coaching report...")
    cv_report = build_cv_only_analysis(
        telemetry=telemetry,
        set_number=set_number,
        target_reps=target_reps,
        prior_set=prior_set,
    )
    if last_gemini_err:
        cv_report = cv_report.model_copy(
            update={
                "cv_vetting_notes": f"{cv_report.cv_vetting_notes or ''} (Last Gemini error: {last_gemini_err})".strip()
            }
        )
    return cv_report, previous_interaction_id


async def answer_spotter_question(
    question: str,
    analysis: dict[str, Any],
    telemetry: dict[str, Any],
) -> dict[str, Any]:
    """
    Spotter Q&A helper for /result Voice/Text bar: answers the athlete's question
    grounded in CV + FormAnalysis and returns a timestamp_sec + planes to seek all 3 videos.
    """
    q_lower = (question or "").strip().lower()
    findings = analysis.get("findings", [])
    reps = telemetry.get("reps", [])

    # Default seek target: worst fault or Rep 1
    seek_sec = 0.0
    planes = ["front", "side", "top"]
    matched_finding = None

    for r in reps:
        if f"rep {r['rep_number']}" in q_lower:
            seek_sec = float(r["start_sec"])
            break

    for f in findings:
        title_l = f.get("title", "").lower()
        key_l = (f.get("metric_key") or "").lower()
        if (
            ("lean" in q_lower or "back" in q_lower or "arch" in q_lower)
            and "lean" in title_l
        ) or (
            ("flare" in q_lower or "elbow" in q_lower or "scap" in q_lower)
            and ("flare" in title_l or "elbow" in title_l)
        ) or (
            ("asym" in q_lower or "uneven" in q_lower or "tilt" in q_lower)
            and ("asym" in title_l or "tilt" in title_l)
        ) or (
            ("lock" in q_lower) and "lock" in title_l
        ):
            matched_finding = f
            seek_sec = float(f.get("timestamp_sec", 0.0))
            planes = f.get("planes_involved", ["front"])
            break

    if matched_finding is None and findings:
        matched_finding = findings[0]
        if seek_sec == 0.0:
            seek_sec = float(matched_finding.get("timestamp_sec", 0.0))
            planes = matched_finding.get("planes_involved", ["front"])

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if api_key:
        try:
            from google import genai
            from google.genai import types

            primary_model, _ = get_configured_models()
            client = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(retry_options=types.HttpRetryOptions(attempts=1)),
            )
            prompt = (
                f"Athlete question: {question}\n"
                f"Set analysis JSON: {json.dumps(analysis, ensure_ascii=False)}\n"
                "Reply in 1-2 crisp sentences citing exact rep/timestamp and camera angle."
            )
            ix = await asyncio.wait_for(
                client.aio.interactions.create(model=primary_model, input=prompt),
                timeout=12.0,
            )
            if getattr(ix, "output_text", None):
                return {
                    "answer": ix.output_text.strip(),
                    "seek_sec": round(seek_sec, 2),
                    "planes": planes,
                }
        except Exception:
            pass

    if "speed" in q_lower or "fatigue" in q_lower or "wobble" in q_lower or "safe" in q_lower:
        safety = analysis.get("safety", {})
        if reps:
            worst_rep = max(reps, key=lambda r: float(r.get("velocity_loss_pct", 0.0)))
            seek_sec = float(worst_rep["start_sec"])
        return {
            "answer": safety.get("summary", "Velocity and stability remained controlled."),
            "seek_sec": round(seek_sec, 2),
            "planes": ["front", "side"],
        }

    if matched_finding:
        return {
            "answer": f"{matched_finding['explanation']} Cue: {matched_finding['fix_cue']}",
            "seek_sec": round(seek_sec, 2),
            "planes": planes,
        }

    return {
        "answer": analysis.get("summary_text", "Set mechanics analyzed across all 3 planes."),
        "seek_sec": round(seek_sec, 2),
        "planes": planes,
    }
