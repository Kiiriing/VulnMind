export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type ScanStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type FindingStatus = "open" | "deferred" | "accepted";
export type PatchStatus = "draft" | "accepted" | "discarded" | "superseded";

export type MemberTier = "free" | "plus" | "pro";
export type Language = "zh" | "en";

export interface User {
  id: string;
  email: string;
  name: string;
  avatar: string;
  tier?: MemberTier;
  is_admin?: boolean;
}

export interface AccountPreferences {
  language: Language;
  theme: "" | "dark" | "light";
  pet_visible: boolean;
  pet_interactive: boolean;
  reduce_motion: boolean;
  restore_last_page: boolean;
  notify_system: boolean;
  notify_feedback: boolean;
}

interface PointsStatus {
  balance: number;
  checked_in_today: boolean;
  reward: number;
  today: string;
}

interface PointsLedgerItem {
  id: string;
  delta: number;
  balance_after: number;
  reason: string;
  ref_id: string | null;
  model: string;
  note: string;
  tokens_in: number;
  tokens_out: number;
  created_at: string;
}

export interface PointsLedgerPage {
  total: number;
  balance: number;
  items: PointsLedgerItem[];
}

interface PointsGrantItem {
  id: string;
  reason: string;
  amount: number;
  remaining: number;
  status: "active" | "used" | "expired" | string;
  ref_id: string | null;
  note: string;
  granted_at: string;
  expires_at: string | null;
  expired_at: string | null;
}

export interface PointsGrantPage {
  total: number;
  items: PointsGrantItem[];
}

export interface CheckinResult extends PointsStatus {
  already_checked_in: boolean;
  ledger_item: PointsLedgerItem | null;
}

interface PlatformModelOption {
  id: string;
  display_name: string;
  model_id: string;
  min_tier: MemberTier;
  tier_label: string;
  locked: boolean;
  description: string;
  points_per_1k: number;
}

export interface PlatformModelAdmin {
  id: string;
  display_name: string;
  model_id: string;
  base_url: string;
  api_key_masked: string;
  api_key_set: boolean;
  min_tier: MemberTier;
  tier_label: string;
  enabled: boolean;
  points_per_1k: number;
  is_locked?: boolean;
  description: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface TierInfo {
  key: MemberTier;
  label: string;
  current: boolean;
  open: boolean;
  models: string[];
}

interface ModelStatus {
  effective_source: "builtin" | "personal" | "none";
  configured: boolean;
  label: string;
  reason: string;
  builtin_model_id: string | null;
  builtin_model_name: string;
  personal_configured: boolean;
  personal_model: string;
}

export interface AccountOverview {
  user: User;
  tier: MemberTier;
  tier_label: string;
  is_admin: boolean;
  points: PointsStatus;
  preferences: AccountPreferences;
  model: ModelStatus;
  models: PlatformModelOption[];
  tiers: TierInfo[];
}

interface NotificationEvent {
  id: string;
  occurred_at: string | null;
  unread: boolean;
}

export interface NotificationSummary {
  system_unread: number;
  feedback_unread: number;
  unread_total: number;
  admin_pending_feedback: number;
  latest_announcement?: NotificationEvent | null;
  latest_owner_reply?: NotificationEvent | null;
}

export interface PetPreferences {
  speech_enabled: boolean;
  message_enabled: boolean;
  rest_enabled: boolean;
  roam_enabled: boolean;
}

export interface PetEquipment {
  head: string;
  neck: string;
  plumage: string;
  effect: string;
}

export interface PetToday {
  day: string;
  checked_in: boolean;
  first_interaction: boolean;
  used: Record<string, number>;
  earned: number;
}

export interface PetSnapshot {
  nickname: string;
  revision: number;
  affinity: number;
  level: number;
  next_threshold: number | null;
  today: PetToday;
  preferences: PetPreferences;
  equipment: PetEquipment;
  unlocked: string[];
}

export interface PetInteractionResult {
  event_id: string;
  action: "pet" | "feed" | "play";
  replayed: boolean;
  capped: boolean;
  delta: number;
  first_delta: number;
  newly_unlocked: string[];
  snapshot: PetSnapshot;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  body: string;
  published_at: string | null;
  created_at: string;
  read: boolean;
}

export interface AnnouncementAdmin {
  id: string;
  title: string;
  body: string;
  status: "draft" | "published" | "withdrawn";
  created_by: string;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

type FeedbackStatus = "pending" | "in_progress" | "resolved";
export type FeedbackKind = "bug" | "suggestion" | "other";

interface FeedbackReply {
  id: string;
  author_id: string;
  author_role: "admin" | "user";
  body: string;
  created_at: string;
}

export interface FeedbackItem {
  id: string;
  owner_id: string;
  kind: FeedbackKind;
  title: string;
  body: string;
  page_path: string;
  status: FeedbackStatus;
  created_at: string;
  updated_at: string;
  unread: boolean;
  replies: FeedbackReply[];
}

export interface FeedbackAdminItem extends FeedbackItem {
  owner_email: string;
  owner_name: string;
}

export interface AccountBundle {
  overview: AccountOverview;
  summary: NotificationSummary;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export interface SourceVersion {
  id: string;
  project_id: string;
  filename: string;
  sha256: string;
  size_bytes: number;
  file_count: number;
  total_bytes: number;
  languages: Record<string, number>;
  skipped: { path: string; reason: string }[];
  created_at: string;
}

export interface SourceFile {
  path: string;
  size: number;
  language: string;
}

export interface SourceDetail extends SourceVersion {
  files: SourceFile[];
}

export interface SourceFileContent {
  path: string;
  language: string;
  content: string;
  line_start: number;
  line_end: number;
  line_count: number;
  truncated: boolean;
}

export interface Scan {
  id: string;
  project_id: string;
  source_version_id: string | null;
  mode: "web" | "source";
  target_url: string | null;
  objective: string;
  status: ScanStatus;
  stage: string;
  progress: number;
  coverage: Record<string, unknown>;
  summary: string;
  stopped_reason: string;
  error: string;
  model: string;
  steps_used: number;
  tokens_in: number;
  tokens_out: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  finding_count: number;
}

export interface ScanStep {
  id: string;
  seq: number;
  tool: string;
  args: Record<string, unknown>;
  command: string;
  status: string;
  exit_code: number | null;
  output: string;
  stderr: string;
  duration_ms: number;
  created_at: string;
}

export interface ScanEvent {
  id: string;
  seq: number;
  kind: string;
  message: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface ScanDetail extends Scan {
  steps: ScanStep[];
  events: ScanEvent[];
  report_md: string | null;
  snapshot: Record<string, unknown>;
}

interface Evidence {
  kind: string;
  path?: string | null;
  url?: string | null;
  header?: string | null;
  line_start?: number | null;
  line_end?: number | null;
  snippet: string;
  verified: boolean;
  note?: string;
  candidates?: { path: string; line: number }[];
}

interface SourceMatch {
  id: string;
  finding_id: string;
  source_version_id: string;
  path: string;
  line_start: number;
  line_end: number;
  snippet: string;
  method: string;
  confidence: number;
  created_at: string;
}

export interface Verification {
  id: string;
  patch_id: string;
  finding_id: string;
  test_name: string;
  base_result: string;
  patched_result: string;
  environment: string;
  tester: string;
  log_excerpt: string;
  created_at: string;
}

export interface PatchBrief {
  id: string;
  finding_id: string;
  finding_title?: string;
  version_no: number;
  status: PatchStatus;
  summary: string;
  reason: string;
  files_changed: { path: string; language?: string; added?: number; removed?: number }[];
  apply_check: string;
  verification_state: string;
  created_by: string;
  created_at: string;
  accepted_at: string | null;
  decided_by: string;
  decision_note: string;
  verification_count: number;
}

export interface PatchDetail extends PatchBrief {
  diff_text: string;
  apply_check_log: string;
  source_version_id: string;
  model: string;
  verifications: Verification[];
}

export interface Finding {
  id: string;
  scan_id: string;
  project_id: string;
  title: string;
  severity: Severity;
  category: string;
  status: FindingStatus;
  location: string;
  summary: string;
  impact: string;
  conditions: string[];
  remediation: string;
  confidence: number;
  verified: boolean;
  created_at: string;
  updated_at: string;
  decision_note: string;
  evidence_count: number;
  patch_count: number;
  source_version_id?: string | null;
  source_matched: boolean;
}

export interface FindingDetail extends Finding {
  evidence: Evidence[];
  source_matches: SourceMatch[];
  patches: PatchBrief[];
}

export interface ProviderSettings {
  provider: string;
  base_url: string;
  model: string;
  api_key_masked: string;
  api_key_set: boolean;
  temperature: number;
  max_tokens: number;
  timeout_seconds: number;
  enable_exploitation: boolean;
  updated_at: string | null;
}

export interface ToolInfo {
  name: string;
  display_name: string;
  category: string;
  description: string;
  binary: string;
  risk: string;
  args_schema: { name: string; type: string; description: string; required: boolean }[];
  available: boolean | null;
}

export interface Overview {
  scans: number;
  findings_open: number;
  findings_total: number;
  patches_pending: number;
  patches_accepted: number;
  sources: number;
  critical_high: number;
  sandbox_mode: string;
  sandbox_ready: boolean;
  model_configured: boolean;
}

interface UsageCallDay {
  date: string;
  calls: number;
}

export interface UsageSummary {
  total_tokens: number;
  tokens_in: number;
  tokens_out: number;
  calls: number;
  favorite_model?: string | null;
  favorite_model_calls?: number;
  scan_calls: number;
  patch_calls: number;
  calls_7d: number;
  call_days: UsageCallDay[];
  peak_day_tokens: number;
  peak_day: string | null;
  longest_task_seconds: number;
  longest_streak_days: number;
  current_streak_days: number;
}

interface UsageDay {
  date: string;
  tokens: number;
}

export interface UsageActivity {
  start: string;
  end: string;
  days: UsageDay[];
}

export interface UsageRecord {
  id: string;
  created_at: string;
  kind: string;
  kind_label: string;
  note: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  tokens_total: number;
  scan_id?: string | null;
  project_id?: string | null;
  project_name?: string;
  objective?: string;
  source?: string;
  points_cost?: number;
  source_origin?: string;
  metering_status?: string;
  operation_type?: string;
}

export interface UsageRecords {
  total: number;
  total_tokens: number;
  items: UsageRecord[];
  period_start?: string;
  period_end_exclusive?: string;
  timezone?: string;
  returned?: number;
  has_more?: boolean;
  tokens_in?: number;
  tokens_out?: number;
}

export interface HealthInfo {
  status: string;
  database: string;
  sandbox: { mode: string; docker: boolean; image_ready: boolean; ready: boolean; image: string };
  model_protocol: string;
  version: string;
}
