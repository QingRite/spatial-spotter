from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Sequence


PlaneType = Literal["front", "side", "top"]
DirectionType = Literal["lower_is_better", "higher_is_better"]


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
    single_phone_blindspot: str = ""

    def evaluate(self, value: float) -> Literal["green", "amber", "red"]:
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
# #1 PRIORITY PROFILE: SHOULDER PRESS / SEATED OVERHEAD PRESS (OHP)
# ==============================================================================
OHP_PROFILE = ExerciseProfile(
    lift_key="ohp",
    display_name="Shoulder Press (Seated OHP)",
    default_equipment="Seated Dumbbells / Barbell Overhead Press",
    placement_hints={
        "front": "Chest height, 2.0 m directly in front (Master Clock · L/R symmetry & forearm stack)",
        "side": "Shoulder height, 2.0 m at 90° side profile (Trunk lean, lumbar arch & bar path)",
        "top": "High 45° overhead angle, 1.8 m tilted down (Scapular-plane elbow angle & rotational tilt)",
    },
    dos=(
        "Brace abs and glutes; keep ribs stacked down over pelvis throughout every rep.",
        "Start each rep cleanly from shoulder level and press smoothly to full overhead lockout.",
        "Keep forearms stacked vertically directly underneath wrists from the bottom drive.",
        "Press with elbows ~30°–45° forward in the scapular plane rather than flared 90° sideways.",
        "Drive left and right arms evenly so both weights lock out level at the top.",
    ),
    donts=(
        "Don't arch your lower back or lean your torso >15° backward to turn OHP into an incline press.",
        "Don't let wrists cave inward or flare wide outside elbows (unstacked forearms).",
        "Don't cut reps short before overhead elbow lockout (<155°).",
        "Don't flare elbows straight out into a 90° T-pose at shoulder height (impingement risk).",
        "Don't twist or hike one shoulder to grind out fatigued reps when bar speed drops.",
    ),
    rules=(
        MetricRule(
            key="trunk_lean_deg",
            title="Backward Trunk Lean (Lumbar Arch)",
            unit="°",
            direction="lower_is_better",
            green_limit=10.0,
            amber_limit=18.0,
            planes=("side",),
            fix_cue="Brace abs hard and keep your ribs pinned down against the pad.",
            watch_headline="Ribs down",
            watch_cue="Brace core and keep ribs down—no backward lean.",
            single_phone_blindspot="Front camera looks straight down the Z-axis and misses sagittal lumbar hyperextension.",
        ),
        MetricRule(
            key="forearm_vertical_deg",
            title="Forearm Vertical Stack",
            unit="°",
            direction="lower_is_better",
            green_limit=10.0,
            amber_limit=18.0,
            planes=("front", "side"),
            fix_cue="Stack your elbows directly beneath your wrists before driving up.",
            watch_headline="Stack elbows",
            watch_cue="Keep forearms vertical directly under the weights.",
        ),
        MetricRule(
            key="elbow_lockout_deg",
            title="Overhead Elbow Lockout",
            unit="°",
            direction="higher_is_better",
            green_limit=165.0,
            amber_limit=152.0,
            planes=("front", "side"),
            fix_cue="Finish each press all the way to full elbow extension overhead.",
            watch_headline="Full lockout",
            watch_cue="Press every rep to full overhead lockout.",
        ),
        MetricRule(
            key="lr_top_asymmetry_pct",
            title="L/R Overhead Lockout Asymmetry",
            unit="%",
            direction="lower_is_better",
            green_limit=6.0,
            amber_limit=12.0,
            planes=("front", "top"),
            fix_cue="Match drive speed on both arms so left and right lock out at equal height.",
            watch_headline="Press evenly",
            watch_cue="Drive weak side evenly so both hands finish level.",
        ),
        MetricRule(
            key="weight_tilt_deg",
            title="Wrist / Weight Line Tilt",
            unit="°",
            direction="lower_is_better",
            green_limit=5.0,
            amber_limit=10.0,
            planes=("front", "top"),
            fix_cue="Keep both hands rising on a level horizontal line.",
            watch_headline="Level hands",
            watch_cue="Keep left and right weights level through mid-range.",
        ),
        MetricRule(
            key="scapular_plane_flare_deg",
            title="Scapular Plane Elbow Path",
            unit="°",
            direction="lower_is_better",
            green_limit=68.0,
            amber_limit=80.0,
            planes=("top",),
            fix_cue="Bring elbows ~30° forward into the scapular plane instead of flaring straight sideways.",
            watch_headline="Tuck elbows 30°",
            watch_cue="Press in scapular plane ~30° forward, don't T-flare.",
            single_phone_blindspot="Front camera projects horizontal shoulder angle flat and misses 90° coronal T-flare.",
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
        "front": "Foot-of-bench chest height, 2.0 m inline (Master Clock · L/R bar tilt & wrist symmetry)",
        "side": "Bench height, 2.0 m at 90° side profile (J-curve bar path, forearm verticality & hip contact)",
        "top": "High 45° head/side-rack angle tilted down (Elbow flare angle & scapular retraction)",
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
            key="forearm_vertical_deg",
            title="Forearm Stack at Bottom",
            unit="°",
            direction="lower_is_better",
            green_limit=10.0,
            amber_limit=18.0,
            planes=("side", "front"),
            fix_cue="Keep elbows stacked directly beneath wrists at chest level.",
            watch_headline="Stack wrists",
            watch_cue="Keep forearms vertical beneath the bar at touchpoint.",
            single_phone_blindspot="Front view alone misses fore-aft elbow drift toward the hips or face.",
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
            green_limit=5.0,
            amber_limit=10.0,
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
        "front": "Hip height, 2.2 m directly in front (Master Clock · Knee valgus & hip shift)",
        "side": "Hip/knee height, 2.2 m at 90° side profile (Hip-crease depth & forward trunk lean)",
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
            key="lr_top_asymmetry_pct",
            title="Lateral Hip / Shoulder Shift",
            unit="%",
            direction="lower_is_better",
            green_limit=6.0,
            amber_limit=12.0,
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
    if any(k in name for k in ("shoulder", "ohp", "overhead", "military", "arnold", " seated press", "db press")):
        return "ohp"
    if any(k in name for k in ("bench", "chest press", "incline press", "floor press")):
        return "bench"
    if any(k in name for k in ("squat", "goblet")):
        return "squat"
    if "press" in name:
        return "ohp"
    return "auto"
