from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal


PlaneType = Literal["front", "side", "top"]
DirectionType = Literal["lower_is_better", "higher_is_better", "visual_only"]
DetectionOwnerType = Literal[
    "cv_and_gemini",
    "gemini_plus_cv_proxy",
    "gemini_visual_primary",
]


@dataclass(frozen=True)
class MetricRule:
    key: str
    title: str
    unit: str
    direction: DirectionType
    green_limit: float
    amber_limit: float
    planes: tuple[PlaneType, ...]
    fix_cue: str
    watch_headline: str
    watch_cue: str
    fault_number: int = 0
    detection_owner: DetectionOwnerType = "cv_and_gemini"
    visual_cues: str = ""
    single_phone_blindspot: str = ""

    def evaluate(self, value: float) -> Literal["green", "amber", "red"]:
        if self.direction == "visual_only":
            return "green"
        if self.direction == "lower_is_better":
            if value <= self.green_limit:
                return "green"
            if value <= self.amber_limit:
                return "amber"
            return "red"
        else:
            if value >= self.green_limit:
                return "green"
            if value >= self.amber_limit:
                return "amber"
            return "red"

    def threshold_label(self) -> str:
        if self.direction == "visual_only":
            return "Gemini visual primary (Side & 45° High)"
        if self.direction == "lower_is_better":
            return f"≤ {self.green_limit:g}{self.unit} green · > {self.amber_limit:g}{self.unit} red"
        return f"≥ {self.green_limit:g}{self.unit} green · < {self.amber_limit:g}{self.unit} red"


@dataclass(frozen=True)
class ExerciseProfile:
    lift_key: Literal["ohp", "bench", "squat"]
    display_name: str
    default_equipment: str
    placement_hints: dict[PlaneType, str]
    dos: tuple[str, ...]
    donts: tuple[str, ...]
    rules: tuple[MetricRule, ...]


# ==============================================================================
# #1 PRIORITY PROFILE: SHOULDER PRESS / SEATED OVERHEAD PRESS (15 CANONICAL FAULTS)
# ==============================================================================
OHP_PROFILE = ExerciseProfile(
    lift_key="ohp",
    display_name="Shoulder Press (Seated OHP)",
    default_equipment="Seated Dumbbells / Barbell Overhead Press",
    placement_hints={
        "front": "Front / 45° High · 2.0 m oblique-coronal view (Master Clock · L/R symmetry, forearm tilt & shrug)",
        "side": "Side · shoulder height, 2.0 m at 90° profile (Trunk lean, bench gap, bar path, depth & knee kick)",
        "top": "Top / High-45° · elevated overhead angle (Scapular-plane elbow angle, A/V forearms & plate clash)",
    },
    dos=(
        "Brace abs and glutes; keep lower back flush with the bench pad and ribs stacked down.",
        "Press with elbows ~30°–45° forward in the scapular plane instead of flaring 90° sideways.",
        "Keep forearms vertical and wrists neutral directly over elbows throughout the press.",
        "Lower under control to ear/chin level (~85°–90° elbow flexion) and drive evenly to full lockout (>165°) over mid-ear.",
        "Keep head neutral against the pad, shoulders depressed away from ears, and feet planted without knee kick.",
    ),
    donts=(
        "Don't arch your lower back off the pad (>20° lean) or flare elbows into a 180° T-shape.",
        "Don't let forearms collapse inward (A-frame) or flare outward (V/Y-shape), or bend wrists back under load.",
        "Don't cut reps shallow (>90° bottom bend) or stop short of lockout (<155°), nor push weights in front of the face or behind the head.",
        "Don't crane your neck forward, shrug traps into your ears, or kick with your knees to launch the weights.",
        "Don't clash dumbbells together at the top or free-fall drop and bounce at the bottom.",
    ),
    rules=(
        # Fault #1: Leaning back or arching
        MetricRule(
            key="trunk_lean_deg",
            fault_number=1,
            title="Leaning Back or Arching",
            unit="°",
            direction="lower_is_better",
            green_limit=14.0,
            amber_limit=22.0,
            planes=("side", "front", "top"),
            detection_owner="cv_and_gemini",
            fix_cue="Brace abs hard and keep your ribs pinned down with lower back flush on the pad.",
            watch_headline="Ribs down",
            watch_cue="Brace core and keep ribs down—no backward lean.",
            visual_cues="Side: daylight gap between lower/mid-back & bench pad, flared ribs; Top: torso elongated forward, weights over face/chest; 45° High: tilted torso, pelvis shifted forward.",
            single_phone_blindspot="Single front camera suffers Z-axis foreshortening and misses sagittal lumbar arch and bench gap.",
        ),
        # Fault #2: Elbows flared out
        MetricRule(
            key="scapular_plane_flare_deg",
            fault_number=2,
            title="Elbows Flared Out",
            unit="°",
            direction="lower_is_better",
            green_limit=70.0,
            amber_limit=82.0,
            planes=("top", "front", "side"),
            detection_owner="cv_and_gemini",
            fix_cue="Bring elbows 30°–45° forward into the scapular plane instead of a wide T-shape.",
            watch_headline="Tuck elbows 30°",
            watch_cue="Press in scapular plane ~30° forward, don't T-flare.",
            visual_cues="Top: upper arms ~180° straight T-shape vs 30–45° scapular plane; Side: elbows stacked directly in line/behind shoulder; 45° High: upper arms point straight laterally.",
            single_phone_blindspot="Front camera projects horizontal shoulder abduction flat and misses impingement-prone 90° coronal T-flare.",
        ),
        # Fault #3: Forearms tilted in (A-frame)
        MetricRule(
            key="forearm_inward_deg",
            fault_number=3,
            title="Forearms Tilted In (A-Frame)",
            unit="°",
            direction="lower_is_better",
            green_limit=16.0,
            amber_limit=26.0,
            planes=("top", "front"),
            detection_owner="cv_and_gemini",
            fix_cue="Keep wrists stacked vertically over elbows—don't let hands drift inward toward ears.",
            watch_headline="Stack wrists out",
            watch_cue="Keep forearms vertical; stop wrists tilting inward.",
            visual_cues="Top: wrists closer to head/ears than elbows; 45° High: forearms visibly angled inward at bottom/mid-range with elbows jutting wider than hands.",
        ),
        # Fault #4: Forearms tilted out (V/Y-shape)
        MetricRule(
            key="forearm_outward_deg",
            fault_number=4,
            title="Forearms Tilted Out (V-Flare)",
            unit="°",
            direction="lower_is_better",
            green_limit=16.0,
            amber_limit=26.0,
            planes=("top", "front"),
            detection_owner="cv_and_gemini",
            fix_cue="Keep elbows directly underneath wrists—don't let hands flare wide outside elbows.",
            watch_headline="Stack elbows",
            watch_cue="Stack elbows under wrists; stop forearms flaring out.",
            visual_cues="Top: wrists noticeably wider than elbows; 45° High: forearms lean outward away from head in bottom half of rep.",
        ),
        # Fault #5a: Uneven press (Wrist height tilt — front/top only, never occluded side!)
        MetricRule(
            key="weight_tilt_deg",
            fault_number=5,
            title="Uneven Press (Weight Tilt)",
            unit="°",
            direction="lower_is_better",
            green_limit=6.0,
            amber_limit=12.0,
            planes=("front", "top"),
            detection_owner="cv_and_gemini",
            fix_cue="Drive both arms at the same speed so weights stay level throughout the press.",
            watch_headline="Press evenly",
            watch_cue="Match weak-side drive so both weights rise level.",
            visual_cues="45° High: clear L/R hand, elbow, shoulder height gap; Top: one weight leads forward/center or shoulders twist; Side: far-side weight peeks above/below near weight.",
        ),
        # Fault #5b: Uneven press (Top elbow asymmetry — front/top only!)
        MetricRule(
            key="top_elbow_asymmetry_deg",
            fault_number=5,
            title="Uneven Press (L/R Lockout Gap)",
            unit="°",
            direction="lower_is_better",
            green_limit=12.0,
            amber_limit=20.0,
            planes=("front", "top"),
            detection_owner="cv_and_gemini",
            fix_cue="Finish both elbows symmetrically at the top without hiking one side.",
            watch_headline="Match top lockout",
            watch_cue="Extend both elbows equally at overhead lockout.",
            visual_cues="45° High & Top: one arm locks out while the opposite elbow remains visibly bent.",
        ),
        # Fault #6: Short of lockout
        MetricRule(
            key="elbow_lockout_deg",
            fault_number=6,
            title="Short of Lockout",
            unit="°",
            direction="higher_is_better",
            green_limit=160.0,
            amber_limit=148.0,
            planes=("side", "front", "top"),
            detection_owner="cv_and_gemini",
            fix_cue="Finish every rep to full overhead elbow extension (>160°) before lowering.",
            watch_headline="Full lockout",
            watch_cue="Press all the way to full elbow extension overhead.",
            visual_cues="Side: clear elbow bend at peak (fails vertical stack); 45° High: bent-arm diamond silhouette reversing early; Top: weights stop wide with elbows bent outward.",
        ),
        # Fault #7: Shallow reps
        MetricRule(
            key="shallow_rep_elbow_deg",
            fault_number=7,
            title="Shallow Reps",
            unit="°",
            direction="lower_is_better",
            green_limit=92.0,
            amber_limit=105.0,
            planes=("side", "front", "top"),
            detection_owner="cv_and_gemini",
            fix_cue="Lower dumbbells all the way to ear/chin level (~90° elbow bend) before pressing up.",
            watch_headline="Go deeper",
            watch_cue="Lower weights to ear/chin level on every rep.",
            visual_cues="Side: elbows stay well above shoulder height, weights stop at eye/forehead level; 45° High: reversal at temples with upper arms angled upward.",
            single_phone_blindspot="Single front view can obscure exact sagittal elbow-to-shoulder depth.",
        ),
        # Fault #8: Finishing in front of the face
        MetricRule(
            key="anterior_lockout_offset_pct",
            fault_number=8,
            title="Finishing in Front of Face",
            unit="%",
            direction="lower_is_better",
            green_limit=22.0,
            amber_limit=35.0,
            planes=("side", "top", "front"),
            detection_owner="cv_and_gemini",
            fix_cue="Push head slightly through at the top so weights stack directly over your mid-ear/shoulders.",
            watch_headline="Stack over ears",
            watch_cue="Finish directly overhead, not out in front of face.",
            visual_cues="Side: arms angled forward off vertical plumb line; Top: weights anterior to forehead/nose at lockout; 45° High: weights obscure face.",
            single_phone_blindspot="Front camera cannot see fore-aft anterior drift off the vertical plumb line.",
        ),
        # Fault #9: Weights behind the head
        MetricRule(
            key="posterior_lockout_offset_pct",
            fault_number=9,
            title="Weights Behind the Head",
            unit="%",
            direction="lower_is_better",
            green_limit=18.0,
            amber_limit=30.0,
            planes=("side", "top", "front"),
            detection_owner="cv_and_gemini",
            fix_cue="Keep weights stacked over mid-ear—don't over-rotate shoulders behind your head.",
            watch_headline="Don't drift back",
            watch_cue="Keep weights over mid-ear—not behind your head.",
            visual_cues="Side: arms angle backward past vertical at top or drop behind ears; Top: hands posterior to crown/shoulder line; 45° High: weights disappear behind ears.",
            single_phone_blindspot="Front camera misses posterior over-rotation behind the coronal plane.",
        ),
        # Fault #10: Head forward or looking up
        MetricRule(
            key="head_forward_proxy_pct",
            fault_number=10,
            title="Head Forward or Looking Up",
            unit="%",
            direction="lower_is_better",
            green_limit=25.0,
            amber_limit=38.0,
            planes=("side", "front", "top"),
            detection_owner="gemini_plus_cv_proxy",
            fix_cue="Keep the back of your head lightly resting on the pad with gaze straight ahead.",
            watch_headline="Head neutral",
            watch_cue="Keep head back on pad and eyes straight ahead.",
            visual_cues="Side: gap behind head off bench pad with chin poking forward or neck hyperextended toward ceiling; 45° High: face tilted up or neck craning; Top: crown juts forward.",
            single_phone_blindspot="Front camera hides sagittal neck craning and bench head-pad gap.",
        ),
        # Fault #11: Shrugging into the ears
        MetricRule(
            key="shrug_ear_shoulder_drop_pct",
            fault_number=11,
            title="Shrugging Into the Ears",
            unit="%",
            direction="lower_is_better",
            green_limit=22.0,
            amber_limit=35.0,
            planes=("front", "top", "side"),
            detection_owner="gemini_plus_cv_proxy",
            fix_cue="Keep upper traps relaxed and shoulders depressed away from your earlobes.",
            watch_headline="Drop shoulders",
            watch_cue="Relax upper traps—keep shoulders down away from ears.",
            visual_cues="45° High: shoulders elevate toward earlobes (hunched upper-trap silhouette, minimal neck); Top: traps bunch erasing ear-shoulder gap; Side: neck hidden behind raised delts.",
        ),
        # Fault #12: Knee kick
        MetricRule(
            key="knee_kick_vel_spike",
            fault_number=12,
            title="Knee Kick Momentum",
            unit=" tl/s",
            direction="lower_is_better",
            green_limit=0.45,
            amber_limit=0.80,
            planes=("side", "front", "top"),
            detection_owner="cv_and_gemini",
            fix_cue="Keep feet planted and knees still—press strictly with your shoulders, not leg bounce.",
            watch_headline="No knee kick",
            watch_cue="Keep legs planted still—strict shoulder press only.",
            visual_cues="Side: clear upward knee/thigh thrust launching weights; 45° High: legs bounce/drive up in sync with press start; Top: knees pop toward camera & feet shift.",
        ),
        # Fault #13: Clashing at the top
        MetricRule(
            key="top_clash_min_dist_pct",
            fault_number=13,
            title="Clashing Weights at Top",
            unit="%",
            direction="higher_is_better",
            green_limit=45.0,
            amber_limit=30.0,
            planes=("top", "front"),
            detection_owner="gemini_plus_cv_proxy",
            fix_cue="Stop hands just short of touching overhead—maintain controlled shoulder-width spacing.",
            watch_headline="Don't clash top",
            watch_cue="Control lockout—keep space between dumbbells at the top.",
            visual_cues="Top: inner dumbbell plates physically touch/bounce outward over head; 45° High: dumbbells collide and tilt inward/recoil at apex; Side: subtle peak jitter.",
        ),
        # Fault #14: Dropping and bouncing
        MetricRule(
            key="eccentric_bounce_ratio",
            fault_number=14,
            title="Dropping and Bouncing",
            unit="x",
            direction="lower_is_better",
            green_limit=1.55,
            amber_limit=2.05,
            planes=("side", "front", "top"),
            detection_owner="cv_and_gemini",
            fix_cue="Control a smooth 2-second lowering phase and pause briefly at ear level—no bounce.",
            watch_headline="Control descent",
            watch_cue="Slow down the lowering phase—no bouncing at bottom.",
            visual_cues="Side: rapid descent with sudden bottom recoil compressing torso/bench; 45° High: free-fall to shoulders & immediate spring with wobble; Top: rapid outward elbow snap.",
        ),
        # Fault #15: Wrists bent back (Gemini Visual Primary)
        MetricRule(
            key="wrists_bent_back",
            fault_number=15,
            title="Wrists Bent Back",
            unit="",
            direction="visual_only",
            green_limit=0.0,
            amber_limit=0.0,
            planes=("side", "front"),
            detection_owner="gemini_visual_primary",
            fix_cue="Punch knuckles toward the ceiling so handles rest over the heel of your palm, not bent back.",
            watch_headline="Knuckles up",
            watch_cue="Keep wrists stacked straight—knuckles pointed to ceiling.",
            visual_cues="Side (primary): clear wrist extension angle with weight behind radius/ulna forearm bones; 45° High: hinged hands with visible dorsal wrist crease and handle deep in palm/fingers; Top: knuckles tilt back exposing palm.",
        ),
    ),
)


# ==============================================================================
# SECONDARY PLUGGABLE PROFILE: BENCH PRESS
# ==============================================================================
BENCH_PROFILE = ExerciseProfile(
    lift_key="bench",
    display_name="Bench Press",
    default_equipment="Barbell / Dumbbell Flat Bench Press",
    placement_hints={
        "front": "Foot-of-bench 45° High · 2.0 m inline (Master Clock · L/R bar tilt & forearm verticality)",
        "side": "Bench height · 2.0 m at 90° side profile (J-curve bar path, forearm stack & hip contact)",
        "top": "High 45° head/side-rack angle tilted down (Elbow flare angle & bar twist)",
    },
    dos=(
        "Retract and depress shoulder blades firmly into the bench pad.",
        "Tuck elbows ~45°–65° on the descent rather than flaring 90° over the neck.",
        "Keep forearms stacked vertically under wrists at the chest touchpoint.",
        "Drive evenly to full elbow lockout while keeping glutes anchored on the pad.",
    ),
    donts=(
        "Don't flare elbows >75° wide aligned with the shoulders.",
        "Don't bounce the weight off the sternum or lift hips off the bench.",
        "Don't press unevenly with one wrist lagging behind the other.",
    ),
    rules=(
        MetricRule(
            key="scapular_plane_flare_deg",
            title="Bench Elbow Flare Angle",
            unit="°",
            direction="lower_is_better",
            green_limit=65.0,
            amber_limit=78.0,
            planes=("top", "front"),
            fix_cue="Tuck elbows ~45°–60° toward your lats on the eccentric descent.",
            watch_headline="Tuck elbows",
            watch_cue="Keep elbows tucked 45-60°, avoid wide T-flare.",
            single_phone_blindspot="Foot-of-bench camera foreshortens horizontal shoulder abduction angle.",
        ),
        MetricRule(
            key="forearm_inward_deg",
            title="Forearm Inward Tilt",
            unit="°",
            direction="lower_is_better",
            green_limit=10.0,
            amber_limit=18.0,
            planes=("side", "front"),
            fix_cue="Keep elbows stacked directly beneath wrists at chest level.",
            watch_headline="Stack wrists",
            watch_cue="Keep forearms vertical beneath the bar at touchpoint.",
        ),
        MetricRule(
            key="elbow_lockout_deg",
            title="Bench Lockout Extension",
            unit="°",
            direction="higher_is_better",
            green_limit=164.0,
            amber_limit=150.0,
            planes=("side", "front"),
            fix_cue="Press smoothly to full elbow lockout over the shoulders.",
            watch_headline="Lock out top",
            watch_cue="Finish every rep to controlled elbow lockout.",
        ),
        MetricRule(
            key="weight_tilt_deg",
            title="Bar / Wrist Levelness",
            unit="°",
            direction="lower_is_better",
            green_limit=3.0,
            amber_limit=6.0,
            planes=("front", "top"),
            fix_cue="Drive left and right sides evenly to eliminate bar tilt.",
            watch_headline="Level bar",
            watch_cue="Match weak-arm drive to keep the bar level.",
        ),
    ),
)


# ==============================================================================
# SECONDARY PLUGGABLE PROFILE: SQUAT
# ==============================================================================
SQUAT_PROFILE = ExerciseProfile(
    lift_key="squat",
    display_name="Squat",
    default_equipment="Barbell / Goblet Squat",
    placement_hints={
        "front": "Hip height · 2.2 m directly in front (Master Clock · Knee valgus & hip shift)",
        "side": "Hip/knee height · 2.2 m at 90° side profile (Hip-crease depth & forward trunk lean)",
        "top": "High 45° front-corner angle tilted down (Stance symmetry & torso rotation)",
    },
    dos=(
        "Brace 360° core pressure before breaking at hips and knees together.",
        "Track knees outward over mid-toes throughout descent and drive.",
        "Hit parallel or below-parallel hip crease depth with a neutral spine.",
        "Keep chest and hips rising at the same rate out of the hole.",
    ),
    donts=(
        "Don't let knees cave inward (valgus) coming out of the bottom.",
        "Don't shoot hips up early into a 'good-morning' squat (>45° trunk pitch spike).",
        "Don't cut depth high above parallel or shift weight asymmetrically to one leg.",
    ),
    rules=(
        MetricRule(
            key="knee_valgus_pct",
            title="Knee Tracking (Valgus Cave)",
            unit="%",
            direction="lower_is_better",
            green_limit=8.0,
            amber_limit=15.0,
            planes=("front", "top"),
            fix_cue="Push knees actively out over your mid-foot on the ascent.",
            watch_headline="Knees out",
            watch_cue="Drive knees outward over toes coming out of the hole.",
        ),
        MetricRule(
            key="trunk_lean_deg",
            title="Forward Trunk Lean",
            unit="°",
            direction="lower_is_better",
            green_limit=38.0,
            amber_limit=48.0,
            planes=("side",),
            fix_cue="Drive upper back into the bar so chest and hips rise together.",
            watch_headline="Chest up",
            watch_cue="Lead with your chest so hips don't shoot up early.",
            single_phone_blindspot="Front camera cannot accurately measure sagittal trunk pitch angle.",
        ),
        MetricRule(
            key="squat_depth_deg",
            title="Bottom Knee/Hip Depth",
            unit="°",
            direction="lower_is_better",
            green_limit=95.0,
            amber_limit=108.0,
            planes=("side",),
            fix_cue="Sit hip crease down to at least parallel before reversing.",
            watch_headline="Hit parallel",
            watch_cue="Sink hip crease to parallel on every rep.",
            single_phone_blindspot="Front camera perspective distorts true hip-crease-to-knee parallel depth.",
        ),
        MetricRule(
            key="weight_tilt_deg",
            title="Lateral Bar / Shoulder Shift",
            unit="°",
            direction="lower_is_better",
            green_limit=4.0,
            amber_limit=8.0,
            planes=("front", "top"),
            fix_cue="Stay centered evenly between both feet on the ascent.",
            watch_headline="Stay centered",
            watch_cue="Push through both feet equally—avoid hip shift.",
        ),
    ),
)


FORM_RULES: dict[str, ExerciseProfile] = {
    "ohp": OHP_PROFILE,
    "bench": BENCH_PROFILE,
    "squat": SQUAT_PROFILE,
}


def get_profile(lift_key: str) -> ExerciseProfile:
    return FORM_RULES.get((lift_key or "ohp").lower(), OHP_PROFILE)


def infer_lift_from_name(exercise_name: str) -> Literal["ohp", "bench", "squat", "auto"]:
    name = (exercise_name or "").strip().lower()
    if not name:
        return "auto"
    if any(k in name for k in ("shoulder", "ohp", "overhead", "military", "arnold", "seated press", "db press")):
        return "ohp"
    if any(k in name for k in ("bench", "chest press", "incline press", "floor press")):
        return "bench"
    if any(k in name for k in ("squat", "goblet")):
        return "squat"
    if "press" in name:
        return "ohp"
    return "auto"
