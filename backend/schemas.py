from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


PlaneType = Literal["front", "side", "top"]
LiftType = Literal["ohp", "bench", "squat"]
SeverityType = Literal["green", "amber", "red"]


class WatchCue(BaseModel):
    headline: str = Field(
        description="Ultra-short glanceable watch headline, maximum 4 words (e.g. 'Ribs down')."
    )
    cue_text: str = Field(
        description="Single actionable coaching cue for next set, maximum 12 words."
    )
    priority: Literal["info", "warning", "critical"] = Field(
        default="info",
        description="Urgency level for Pixel Watch haptic/notification priority.",
    )


class FaultFinding(BaseModel):
    id: str = Field(description="Short snake_case identifier for the finding.")
    title: str = Field(description="Concise human-readable title of form check or fault.")
    severity: SeverityType = Field(
        description="Traffic-light status: green (good), amber (minor drift), red (fault/risk)."
    )
    timestamp_sec: float = Field(
        ge=0.0,
        description="Exact timestamp in seconds on the master (front) video clock.",
    )
    rep_number: Optional[int] = Field(
        default=None,
        description="1-based rep number associated with this finding, if applicable.",
    )
    planes_involved: list[PlaneType] = Field(
        default_factory=lambda: ["front"],
        description="Camera angles where this finding is clearly observed.",
    )
    metric_key: Optional[str] = Field(
        default=None,
        description="Rule metric key from form_rules.py (e.g. 'trunk_lean_deg').",
    )
    fault_number: Optional[int] = Field(
        default=None,
        description="Canonical fault number (1-15 for Shoulder Press), if applicable.",
    )
    detection_owner: Optional[str] = Field(
        default=None,
        description="Detection owner: 'cv_and_gemini', 'gemini_plus_cv_proxy', or 'gemini_visual_primary'.",
    )
    measured_value: Optional[str] = Field(
        default=None,
        description="Formatted CV measurement (e.g. '21.4°' or '14.2%').",
    )
    rule_threshold: Optional[str] = Field(
        default=None,
        description="Target threshold from form_rules.py (e.g. '≤ 10° green / > 18° red').",
    )
    explanation: str = Field(
        description="Grounded biomechanical explanation citing the camera view and measurement."
    )
    fix_cue: str = Field(
        description="Actionable corrective cue for the lifter."
    )


class RepSafetyItem(BaseModel):
    rep_number: int = Field(ge=1)
    start_sec: float = Field(ge=0.0)
    peak_sec: float = Field(ge=0.0)
    end_sec: float = Field(ge=0.0)
    duration_sec: float = Field(ge=0.0)
    concentric_velocity: float = Field(
        ge=0.0,
        description="Normalized concentric upward speed (torso-lengths/sec).",
    )
    velocity_loss_pct: float = Field(
        ge=0.0,
        description="Percentage concentric velocity drop vs fastest early rep.",
    )
    wobble_spike_pct: float = Field(
        ge=0.0,
        le=300.0,
        description="Percentage lateral/path wobble increase vs baseline, capped at 300%.",
    )
    danger_flag: bool = Field(
        default=False,
        description="True when velocity_loss_pct > 20% AND wobble_spike_pct > 50%.",
    )
    rep_score: int = Field(ge=0, le=100, default=100)
    fault_tags: list[str] = Field(default_factory=list)


class SafetyReport(BaseModel):
    failure_risk: bool = Field(
        default=False,
        description="True if any rep triggered the CV fatigue+instability danger rule.",
    )
    fatigue_detected: bool = Field(
        default=False,
        description="True if velocity loss exceeded 20% on any rep.",
    )
    max_velocity_loss_pct: float = Field(ge=0.0, default=0.0)
    max_wobble_spike_pct: float = Field(ge=0.0, le=300.0, default=0.0)
    summary: str = Field(
        default="Concentric bar speed and stability remained within safe bounds."
    )
    reps: list[RepSafetyItem] = Field(default_factory=list)


class MissedFaultItem(BaseModel):
    title: str
    caught_by_plane: PlaneType
    timestamp_sec: float
    measured_value: str
    why_front_missed: str


class ProofComparison(BaseModel):
    single_phone_score_estimate: int = Field(ge=0, le=100)
    three_phone_score: int = Field(ge=0, le=100)
    single_phone_caught: list[str] = Field(default_factory=list)
    three_phones_caught: list[str] = Field(default_factory=list)
    missed_by_single_phone: list[MissedFaultItem] = Field(default_factory=list)


class GeminiFormDraft(BaseModel):
    """Schema passed directly to Gemini structured JSON output (Gemini is primary form judge)."""

    detected_lift: LiftType
    detected_equipment: str
    rep_count: Optional[int] = Field(
        default=None,
        ge=0,
        description="Visually verified rep count (used if CV missed reps due to severe occlusion).",
    )
    overall_score: int = Field(ge=0, le=100)
    summary_text: str
    vs_previous_set: Optional[str] = None
    cv_tracking_confidence: Literal["high", "medium", "low"] = Field(
        default="high",
        description="Visual verdict on how accurately the plotted CV skeleton joints tracked the lifter's real limbs.",
    )
    cv_vetting_notes: Optional[str] = Field(
        default=None,
        description="Concise 1-2 sentence fact-check of the plotted CV skeleton lines, noting any false-positive CV faults overruled or visual faults added.",
    )
    findings: list[FaultFinding]
    safety_summary: str
    next_set_watch_cue: WatchCue


class FormAnalysis(BaseModel):
    """Authoritative set analysis returned to the frontend & watch."""

    set_number: int = Field(ge=1)
    detected_lift: LiftType
    detected_equipment: str
    rep_count: int = Field(ge=0)
    target_reps: Optional[int] = None
    overall_score: int = Field(ge=0, le=100)
    summary_text: str
    vs_previous_set: Optional[str] = None
    cv_tracking_confidence: Literal["high", "medium", "low"] = "high"
    cv_vetting_notes: Optional[str] = None
    findings: list[FaultFinding] = Field(default_factory=list)
    safety: SafetyReport
    next_set_watch_cue: WatchCue
    proof_comparison: Optional[ProofComparison] = None
    dos: list[str] = Field(default_factory=list)
    donts: list[str] = Field(default_factory=list)
    analysis_source: Literal[
        "gemini_primary", "gemini_fallback", "golden_cache", "cv_only"
    ] = "cv_only"
    model_used: str = "cv-deterministic"
    watch_delivery: Optional[dict[str, Any]] = None


def clamp_words(text: str, max_words: int, fallback: str) -> str:
    cleaned = " ".join((text or "").strip().split())
    if not cleaned:
        return fallback
    words = cleaned.split(" ")
    if len(words) <= max_words:
        return cleaned
    return " ".join(words[:max_words]).rstrip(".,;:-")


def clamp_watch_cue(cue: WatchCue) -> WatchCue:
    return WatchCue(
        headline=clamp_words(cue.headline, 4, "Brace & stack"),
        cue_text=clamp_words(
            cue.cue_text, 12, "Brace core, keep ribs down, press evenly overhead."
        ),
        priority=cue.priority,
    )


def apply_cv_guardrails(
    analysis: FormAnalysis,
    cv_telemetry: dict[str, Any],
    duration_sec: float,
) -> FormAnalysis:
    """
    Post-processing guardrails:
    1. Overwrite rep_count and safety report strictly with deterministic CV truth.
    2. Clamp finding timestamps within [0.0, duration_sec].
    3. Clamp watch cue to <=4-word headline and <=12-word cue_text.
    """
    cv_rep_count = int(cv_telemetry.get("rep_count", analysis.rep_count))
    # Preserve deterministic CV rep count when CV detected reps; if CV returned 0 due to
    # heavy occlusion, allow Gemini's visually verified rep count to rescue it.
    final_rep_count = cv_rep_count if cv_rep_count > 0 else max(0, int(analysis.rep_count))
    cv_safety_raw = cv_telemetry.get("safety")

    if cv_safety_raw:
        cv_safety = SafetyReport.model_validate(cv_safety_raw)
        # Keep Gemini's richer prose summary if non-empty, while enforcing CV booleans & numbers
        if analysis.safety and analysis.safety.summary:
            cv_safety.summary = analysis.safety.summary
    else:
        cv_safety = analysis.safety

    max_t = max(0.0, float(duration_sec))
    clamped_findings: list[FaultFinding] = []
    for f in analysis.findings:
        ts = min(max(0.0, float(f.timestamp_sec)), max_t) if max_t > 0 else max(0.0, float(f.timestamp_sec))
        planes = [p for p in f.planes_involved if p in ("front", "side", "top")] or ["front"]
        clamped_findings.append(
            f.model_copy(update={"timestamp_sec": round(ts, 2), "planes_involved": planes})
        )

    cv_proof_raw = cv_telemetry.get("proof_comparison")
    proof = (
        ProofComparison.model_validate(cv_proof_raw)
        if cv_proof_raw
        else analysis.proof_comparison
    )

    return analysis.model_copy(
        update={
            "rep_count": final_rep_count,
            "safety": cv_safety,
            "findings": clamped_findings,
            "next_set_watch_cue": clamp_watch_cue(analysis.next_set_watch_cue),
            "proof_comparison": proof,
        }
    )
