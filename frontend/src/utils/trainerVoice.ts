import { CameraAngle, FaultFinding, LiftOverride, LiftType, MissedFaultItem, SafetyReport } from '../types';

export interface TrainerFaultCopy {
  title: string;
  explanation: string;
  fixCue: string;
  severityLabel: string;
}

const ANGLE_NAMES: Record<CameraAngle, string> = {
  front: 'front',
  side: 'side',
  top: 'overhead',
};

const LIFT_DISPLAY_NAMES: Record<LiftType, string> = {
  ohp: 'Shoulder Press',
  bench: 'Bench Press',
  squat: 'Squat',
};

export function friendlyLiftName(lift?: LiftOverride | null): string {
  if (!lift || lift === 'auto') return 'Auto-Detect Lift';
  return LIFT_DISPLAY_NAMES[lift] || 'Lift';
}

/**
 * Lightly translates clinical / biomechanics terms into natural gym-trainer language
 * while keeping real numbers, rep references, and cues intact.
 */
export function humanizeTrainerText(text: string): string {
  if (!text) return text;
  let out = text;
  out = out.replace(
    /\borthogonal\s+(TOP|SIDE|FRONT)\s+plane perspective\b/gi,
    (_match: string, p: string) =>
      `${ANGLE_NAMES[p.toLowerCase() as CameraAngle] || p.toLowerCase()} camera angle`
  );

  const replacements: [RegExp, string][] = [
    [/\blumbar hyperextend(?:ed|s|ing)?\b/gi, 'lower back arched'],
    [/\blumbar hyperextension\b/gi, 'lower-back arch'],
    [/\bsagittal lumbar arch\b/gi, 'lower-back arch'],
    [/\blumbar lean\b/gi, 'lower-back lean'],
    [/\bscapular[\s-]plane\b/gi, 'natural pressing angle'],
    [/\bhorizontal shoulder abduction\b/gi, 'elbows flaring out sideways'],
    [/\b90°?\s*coronal T-flare\b/gi, 'wide 90° T-flare'],
    [/\bcoronal plane\b/gi, 'side-to-side line'],
    [/\bsagittal plane\b/gi, 'side profile'],
    [/\bsagittal\b/gi, 'side-view'],
    [/\bcoronal\b/gi, 'front-view'],
    [/\bZ-axis foreshortening\b/gi, 'flat depth perspective'],
    [/\bconcentric speed\b/gi, 'pushing speed'],
    [/\bconcentric velocity\b/gi, 'pushing speed'],
    [/\beccentric descent\b/gi, 'lowering phase'],
    [/\beccentric\b/gi, 'lowering'],
    [/\bconcentric\b/gi, 'pushing'],
    [/\bshoulders depressed\b/gi, 'shoulders relaxed down'],
    [/\bdepress shoulder blades\b/gi, 'pull your shoulder blades down'],
    [/\banterior\b/gi, 'forward'],
    [/\bposterior\b/gi, 'backward'],
    [/\blateral wobble spike\b/gi, 'side-to-side shake'],
    [/\blateral wobble\b/gi, 'side-to-side shake'],
    [/\bvertical plumb line\b/gi, 'straight overhead line'],
    [/\bvalgus\b/gi, 'inward cave'],
    [/\belbow flexion\b/gi, 'elbow bend'],
    [/\boverhead elbow extension\b/gi, 'full lockout overhead'],
    [/\btrunk pitch spike\b/gi, 'forward chest drop'],
    [/\bupper traps\b/gi, 'neck and upper shoulders'],
    [/\b2D projection\b/gi, 'front view alone'],
    [/\bSIDE view\b/g, 'side angle'],
    [/\bTOP view\b/g, 'overhead angle'],
    [/\bFRONT view\b/g, 'front angle'],
  ];

  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

interface FaultTemplate {
  title: string;
  red: (repPrefix: string, val: string) => string;
  amber: (repPrefix: string, val: string) => string;
  green: (val: string) => string;
  fixCue: string;
}

const FAULT_TEMPLATES: Record<string, FaultTemplate> = {
  trunk_lean_deg: {
    title: 'Arching Your Lower Back',
    red: (rep, val) => `${rep}Your lower back pulled off the pad and leaned back (${val}) — turning the press into an incline push.`,
    amber: (rep, val) => `${rep}You started leaning back slightly (${val}) as the weight got heavier.`,
    green: (val) => `Great core brace — your back stayed solid against the pad (${val}).`,
    fixCue: 'Squeeze your abs, pull your ribs down, and keep your lower back glued to the pad.',
  },
  scapular_plane_flare_deg: {
    title: 'Elbows Flaring Too Wide',
    red: (rep, val) => `${rep}Your elbows flared straight out to the sides (${val}), putting extra stress on your front shoulders.`,
    amber: (rep, val) => `${rep}Your elbows drifted a little wide (${val}) during the press.`,
    green: (val) => `Nice elbow angle — you pressed right in your strongest natural groove (${val}).`,
    fixCue: 'Tuck your elbows slightly forward (~30°–45°) instead of flaring out into a flat T-shape.',
  },
  forearm_inward_deg: {
    title: 'Hands Drifting Inward',
    red: (rep, val) => `${rep}Your hands tilted inward toward your head (${val}) instead of staying stacked right over your elbows.`,
    amber: (rep, val) => `${rep}Your forearms tilted slightly inward (${val}) mid-rep.`,
    green: (val) => `Clean forearm stack — wrists stayed lined up over your elbows (${val}).`,
    fixCue: 'Keep your forearms straight up and down like pillars — stack your wrists right over your elbows.',
  },
  forearm_outward_deg: {
    title: 'Hands Flaring Wide',
    red: (rep, val) => `${rep}Your hands drifted outside your elbows (${val}), leaking power and stressing your elbows.`,
    amber: (rep, val) => `${rep}Your forearms tilted slightly outward (${val}) on the push.`,
    green: (val) => `Strong vertical alignment — elbows stayed tucked neatly under your hands (${val}).`,
    fixCue: 'Keep your elbows directly underneath your wrists all the way up.',
  },
  weight_tilt_deg: {
    title: 'Pressing Unevenly',
    red: (rep, val) => `${rep}One arm took over while the other lagged behind (${val} tilt).`,
    amber: (rep, val) => `${rep}One side rose slightly faster than the other (${val} tilt).`,
    green: (val) => `Super balanced press — both sides moved together (${val}).`,
    fixCue: 'Focus on pushing at the same pace with both arms so the weights stay level.',
  },
  top_elbow_asymmetry_deg: {
    title: 'Uneven Top Lockout',
    red: (rep, val) => `${rep}One arm locked out at the top while the other stayed bent (${val} difference).`,
    amber: (rep, val) => `${rep}One side finished slightly higher than the other (${val} gap).`,
    green: (val) => `Even finish — both arms locked out together (${val}).`,
    fixCue: 'Finish both arms tall at the top without hiking one shoulder higher.',
  },
  elbow_lockout_deg: {
    title: 'Not Locking Out Fully',
    red: (rep, val) => `${rep}You cut the top of the rep short with bent elbows (${val}) instead of pressing all the way tall.`,
    amber: (rep, val) => `${rep}You stopped just shy of a full overhead finish (${val}).`,
    green: (val) => `Full, strong overhead lockout at the top (${val}).`,
    fixCue: 'Press all the way up until your arms are fully extended overhead before lowering.',
  },
  shallow_rep_elbow_deg: {
    title: 'Cutting Reps Shallow',
    red: (rep, val) => `${rep}You turned the rep around early near eye level (${val}) instead of coming down to full depth.`,
    amber: (rep, val) => `${rep}Your bottom position was a little high (${val}).`,
    green: (val) => `Great depth — you hit a full range of motion on every rep (${val}).`,
    fixCue: 'Lower the weights smoothly down to ear/chin height before driving back up.',
  },
  anterior_lockout_offset_pct: {
    title: 'Pressing Forward in Front of Face',
    red: (rep, val) => `${rep}You finished with the weights out in front of your face (${val} forward) instead of stacked overhead.`,
    amber: (rep, val) => `${rep}The weights drifted slightly forward at the top (${val}).`,
    green: (val) => `Great overhead path — weights finished stacked cleanly over your shoulders (${val}).`,
    fixCue: 'Poke your head slightly through at the top so the weights finish straight over your ears.',
  },
  posterior_lockout_offset_pct: {
    title: 'Drifting Behind Your Head',
    red: (rep, val) => `${rep}The weights drifted too far back behind your head (${val}), putting extra strain on your shoulders.`,
    amber: (rep, val) => `${rep}Your hands drifted slightly behind your ears at lockout (${val}).`,
    green: (val) => `Solid overhead stack — weights stayed right over your ears without drifting back (${val}).`,
    fixCue: 'Finish straight over your mid-ear — don’t let your arms pull back behind your head.',
  },
  head_forward_proxy_pct: {
    title: 'Poking Your Head Forward',
    red: (rep, val) => `${rep}Your head pulled off the pad and craned forward (${val}) while pushing through the rep.`,
    amber: (rep, val) => `${rep}Your chin poked slightly forward off the bench (${val}).`,
    green: (val) => `Relaxed neck — your head stayed steady and neutral (${val}).`,
    fixCue: 'Rest the back of your head lightly on the pad and look straight ahead.',
  },
  shrug_ear_shoulder_drop_pct: {
    title: 'Shrugging Your Shoulders',
    red: (rep, val) => `${rep}Your shoulders hunched up toward your ears (${val}), letting your neck take over from your delts.`,
    amber: (rep, val) => `${rep}Your shoulders crept up a bit toward your ears (${val}).`,
    green: (val) => `Nice shoulder control — neck stayed loose with zero shrugging (${val}).`,
    fixCue: 'Drop your shoulders away from your ears and keep your neck relaxed as you press.',
  },
  knee_kick_vel_spike: {
    title: 'Using Leg Bounce',
    red: (rep, val) => `${rep}Your legs kicked upward to help launch the weights (${val}) instead of keeping it strict.`,
    amber: (rep, val) => `${rep}There was a small leg bounce at the start of the push (${val}).`,
    green: (val) => `Strictly upper body — your feet stayed planted with zero leg kick (${val}).`,
    fixCue: 'Keep your feet planted flat and legs still — let your shoulders do all the work.',
  },
  top_clash_min_dist_pct: {
    title: 'Clanking Dumbbells at Top',
    red: (rep, val) => `${rep}The dumbbells knocked together at the top (${val} spacing), throwing off your balance.`,
    amber: (rep, val) => `${rep}The weights came very close to clashing overhead (${val} spacing).`,
    green: (val) => `Controlled top finish — plenty of space between the weights (${val}).`,
    fixCue: 'Stop your hands just short of touching at the top to keep tension on your shoulders.',
  },
  eccentric_bounce_ratio: {
    title: 'Dropping Too Fast & Bouncing',
    red: (rep, val) => `${rep}The weights dropped too quickly and bounced at the bottom (${val} speed ratio).`,
    amber: (rep, val) => `${rep}Your lowering tempo sped up a bit near the bottom (${val}).`,
    green: (val) => `Smooth, controlled lowering with zero bounce at the bottom (${val}).`,
    fixCue: 'Lower on a smooth 2-second count and pause briefly at ear level before pressing.',
  },
  wrists_bent_back: {
    title: 'Wrists Bending Back',
    red: (rep) => `${rep}Your wrists rolled backward under the weight instead of staying straight and strong.`,
    amber: (rep) => `${rep}Your wrists bent back slightly while pressing.`,
    green: () => `Strong, straight wrists stacked cleanly under the weight.`,
    fixCue: 'Point your knuckles straight toward the ceiling so the weight rests over the base of your palm.',
  },
  knee_valgus_pct: {
    title: 'Knees Caving Inward',
    red: (rep, val) => `${rep}Your knees buckled inward coming out of the bottom (${val}).`,
    amber: (rep, val) => `${rep}Your knees drifted slightly inward on the drive up (${val}).`,
    green: (val) => `Strong knee tracking right over your toes (${val}).`,
    fixCue: 'Actively push your knees outward over your toes as you stand up.',
  },
  squat_depth_deg: {
    title: 'Squatting Too High',
    red: (rep, val) => `${rep}You reversed above parallel (${val}) instead of sinking to full depth.`,
    amber: (rep, val) => `${rep}You stopped just shy of parallel (${val}).`,
    green: (val) => `Great depth — hips dropped cleanly to parallel (${val}).`,
    fixCue: 'Sit your hips down until your thighs reach at least parallel before driving up.',
  },
};

export function formatFindingForTrainer(f: FaultFinding): TrainerFaultCopy {
  const severityLabel =
    f.severity === 'red' ? 'Fix First' : f.severity === 'amber' ? 'Watch This' : 'Nailed It';

  const tpl = f.metric_key ? FAULT_TEMPLATES[f.metric_key] : undefined;
  const repPrefix = f.rep_number ? `On Rep ${f.rep_number}, ` : '';
  const valStr = f.measured_value || '';

  // Detect robotic backend template explanations so we can rewrite them cleanly
  const isRoboticExplanation =
    /^(Form breakdown on Rep|Moderate drift on Rep|Solid mechanics on)/i.test(f.explanation || '');

  if (tpl) {
    const explanation =
      isRoboticExplanation || !f.explanation
        ? f.severity === 'red'
          ? tpl.red(repPrefix, valStr)
          : f.severity === 'amber'
          ? tpl.amber(repPrefix, valStr)
          : tpl.green(valStr)
        : humanizeTrainerText(f.explanation);

    return {
      title: tpl.title,
      explanation,
      fixCue: tpl.fixCue,
      severityLabel,
    };
  }

  return {
    title: humanizeTrainerText(f.title),
    explanation: humanizeTrainerText(f.explanation),
    fixCue: humanizeTrainerText(f.fix_cue),
    severityLabel,
  };
}

export function formatSafetySummaryForTrainer(safety: SafetyReport): string {
  const spd = Math.round(safety.max_velocity_loss_pct || 0);
  const wob = Math.round(safety.max_wobble_spike_pct || 0);
  const dangerRep = safety.reps.find((r) => r.danger_flag);

  if (safety.failure_risk && dangerRep) {
    return `Heads up on Rep ${dangerRep.rep_number} — your press slowed down by ${spd}% and started shaking hard. Rack it safe, take a full rest, or drop the weight slightly next set.`;
  }
  if (safety.fatigue_detected) {
    return `Fatigue is starting to build (push speed slowed ${spd}%). Take your full rest before the next set to keep your form crisp.`;
  }
  if (safety.reps.length > 0) {
    return `Great pacing and control across all ${safety.reps.length} reps — steady bar speed (${spd}% slowdown max) and almost no wobble (${wob}%).`;
  }
  return humanizeTrainerText(safety.summary);
}

export function formatMissedFaultForTrainer(m: MissedFaultItem): {
  title: string;
  whyMissed: string;
  cameraLabel: string;
} {
  const cameraLabel = ANGLE_NAMES[m.caught_by_plane] || m.caught_by_plane;
  const why = humanizeTrainerText(m.why_front_missed || '');

  let friendlyWhy = why;
  if (/^Requires /i.test(why)) {
    friendlyWhy =
      m.caught_by_plane === 'top'
        ? 'From straight ahead everything looks fine — only the overhead camera sees your elbow and wrist angle.'
        : 'From straight ahead depth looks flat — only the side camera catches your true arm and back angle.';
  }

  const matchedTpl = Object.values(FAULT_TEMPLATES).find(
    (t) => t.title.toLowerCase() === m.title.toLowerCase()
  );

  // Map common original titles to trainer titles
  const titleMap: Record<string, string> = {
    'Short of Lockout': 'Not Locking Out Fully',
    'Forearms Tilted In (A-Frame)': 'Hands Drifting Inward',
    'Forearms Tilted Out (V-Flare)': 'Hands Flaring Wide',
    'Elbows Flared Out': 'Elbows Flaring Too Wide',
    'Leaning Back or Arching': 'Arching Your Lower Back',
    'Head Forward or Looking Up': 'Poking Your Head Forward',
    'Shrugging Into the Ears': 'Shrugging Your Shoulders',
    'Uneven Press (Weight Tilt)': 'Pressing Unevenly',
  };

  return {
    title: titleMap[m.title] || matchedTpl?.title || humanizeTrainerText(m.title),
    whyMissed: friendlyWhy,
    cameraLabel,
  };
}
