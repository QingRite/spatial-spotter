export type CameraAngle = 'front' | 'side' | 'top';
export type LiftType = 'ohp' | 'bench' | 'squat';
export type LiftOverride = 'auto' | LiftType;
export type SeverityType = 'green' | 'amber' | 'red';

export interface PhoneStatus {
  angle: CameraAngle;
  connected: boolean;
  camera_on: boolean;
  landscape: boolean;
  ready: boolean;
  recording: boolean;
  upload_status: 'idle' | 'uploading' | 'uploaded' | 'error';
  upload_progress: number;
  last_seen: number;
}

export interface WatchStatus {
  connected: boolean;
  bpm: number | null;
  last_seen: number;
}

export interface WorkoutPlanRow {
  id: string;
  exercise: string;
  sets: number;
  reps: string;
  weight: string;
  rest_sec: number;
  inferred_lift: LiftOverride;
}

export interface PlanTarget {
  exercise_index: number;
  total_exercises: number;
  set_in_exercise: number;
  total_sets: number;
  exercise: string;
  reps: string;
  weight: string;
  rest_sec: number;
  inferred_lift: LiftOverride;
}

export interface WatchCue {
  headline: string;
  cue_text: string;
  priority: 'info' | 'warning' | 'critical';
}

export interface FaultFinding {
  id: string;
  title: string;
  severity: SeverityType;
  timestamp_sec: number;
  rep_number?: number | null;
  planes_involved: CameraAngle[];
  metric_key?: string | null;
  fault_number?: number | null;
  detection_owner?: string | null;
  measured_value?: string | null;
  rule_threshold?: string | null;
  explanation: string;
  fix_cue: string;
}

export interface RepSafetyItem {
  rep_number: number;
  start_sec: number;
  peak_sec: number;
  end_sec: number;
  duration_sec: number;
  concentric_velocity: number;
  velocity_loss_pct: number;
  wobble_spike_pct: number;
  danger_flag: boolean;
  rep_score: number;
  fault_tags: string[];
}

export interface SafetyReport {
  failure_risk: boolean;
  fatigue_detected: boolean;
  max_velocity_loss_pct: number;
  max_wobble_spike_pct: number;
  summary: string;
  reps: RepSafetyItem[];
}

export interface MissedFaultItem {
  title: string;
  caught_by_plane: CameraAngle;
  timestamp_sec: number;
  measured_value: string;
  why_front_missed: string;
}

export interface ProofComparison {
  single_phone_score_estimate: number;
  three_phone_score: number;
  single_phone_caught: string[];
  three_phones_caught: string[];
  missed_by_single_phone: MissedFaultItem[];
}

export interface FormAnalysis {
  set_number: number;
  detected_lift: LiftType;
  detected_equipment: string;
  rep_count: number;
  target_reps?: number | null;
  overall_score: number;
  summary_text: string;
  vs_previous_set?: string | null;
  cv_tracking_confidence?: 'high' | 'medium' | 'low';
  cv_vetting_notes?: string | null;
  findings: FaultFinding[];
  safety: SafetyReport;
  next_set_watch_cue: WatchCue;
  proof_comparison?: ProofComparison | null;
  dos: string[];
  donts: string[];
  analysis_source: 'gemini_primary' | 'gemini_fallback' | 'golden_cache' | 'cv_only';
  model_used: string;
  watch_delivery?: {
    sent: boolean;
    watch_alerts_enabled: boolean;
    channel: string;
    detail: string;
    wear_os_ws_pushed?: boolean;
  } | null;
}

export interface ProgressStep {
  step: string;
  ts: number;
}

export interface SetResultEntry {
  set_number: number;
  is_golden: boolean;
  golden_id?: number | null;
  status: 'analyzing' | 'complete' | 'error';
  progress_steps: ProgressStep[];
  video_urls: Partial<Record<CameraAngle, string>>;
  grid_url?: string | null;
  cv_full_url?: string | null;
  telemetry?: Record<string, any> | null;
  analysis?: FormAnalysis | null;
  error?: string;
  created_at: number;
}

export interface RoomStateSnapshot {
  room: string;
  athlete_name: string;
  lift_override: LiftOverride;
  effective_lift: LiftOverride;
  plan: WorkoutPlanRow[];
  active_plan_index: number;
  active_plan_set: number;
  plan_target: PlanTarget | null;
  current_set_number: number;
  capture_state: 'idle' | 'countdown' | 'recording' | 'uploading' | 'analyzing';
  countdown_sec: number;
  countdown_started_at: number;
  recording_started_at: number;
  expected_angles: CameraAngle[];
  uploaded_angles: CameraAngle[];
  phones: Record<CameraAngle, PhoneStatus>;
  all_phones_ready: boolean;
  watch: WatchStatus;
  sets: Record<string, SetResultEntry>;
}

export interface AppConfig {
  gemini_model: string;
  gemini_fallback_models: string[];
  gemini_key_configured: boolean;
  watch_alerts_enabled: boolean;
  ntfy_topic_configured: boolean;
  pose_model_ready: boolean;
  pose_model_name: string;
  golden_sets_available: number[];
  profiles: Record<
    LiftType,
    {
      display_name: string;
      default_equipment: string;
      placement_hints: Record<CameraAngle, string>;
      dos: string[];
      donts: string[];
    }
  >;
}
