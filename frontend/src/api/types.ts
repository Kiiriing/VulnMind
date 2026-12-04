export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type ScanStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type FindingStatus = "open" | "deferred" | "accepted";
export type PatchStatus = "draft" | "accepted" | "discarded" | "superseded";

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  created_at: string;
  scan_count: number;
  finding_count: number;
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

export interface Evidence {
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

export interface SourceMatch {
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

export interface UsageCallDay {
  date: string;
  calls: number;
}

export interface UsageSummary {
  total_tokens: number;
  tokens_in: number;
  tokens_out: number;
  calls: number;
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

export interface UsageDay {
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
}

export interface UsageRecords {
  total: number;
  total_tokens: number;
  items: UsageRecord[];
}

export interface HealthInfo {
  status: string;
  database: string;
  sandbox: { mode: string; docker: boolean; image_ready: boolean; ready: boolean; image: string };
  model_protocol: string;
  version: string;
}
