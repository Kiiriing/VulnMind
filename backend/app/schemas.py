from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserOut(ORMModel):
    id: str
    email: str
    name: str


class AuthOut(BaseModel):
    token: str
    user: UserOut


class RegisterIn(BaseModel):
    email: str
    name: str = ""
    password: str = Field(min_length=8)


class LoginIn(BaseModel):
    email: str
    password: str


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""


class ProjectOut(ORMModel):
    id: str
    name: str
    description: str
    created_at: datetime
    scan_count: int = 0
    finding_count: int = 0


class SourceVersionOut(ORMModel):
    id: str
    project_id: str
    filename: str
    sha256: str
    size_bytes: int
    file_count: int
    total_bytes: int
    languages: Dict[str, int] = {}
    skipped: List[Dict[str, Any]] = []
    created_at: datetime


class SourceFileEntry(BaseModel):
    path: str
    size: int
    language: str


class SourceDetailOut(SourceVersionOut):
    files: List[SourceFileEntry] = []


class SourceFileOut(BaseModel):
    path: str
    language: str
    content: str
    line_start: int
    line_end: int
    line_count: int
    truncated: bool


class ScanCreateIn(BaseModel):
    mode: str = "web"
    project_id: Optional[str] = None
    project_name: str = ""
    target_url: Optional[str] = None
    objective: str = ""
    source_version_id: Optional[str] = None
    authorization_confirmed: bool = False
    authorization_note: str = ""
    options: Dict[str, Any] = {}


class ScanOut(ORMModel):
    id: str
    project_id: str
    source_version_id: Optional[str]
    mode: str
    target_url: Optional[str]
    objective: str
    status: str
    stage: str
    progress: int
    coverage: Dict[str, Any] = {}
    summary: str = ""
    stopped_reason: str = ""
    error: str = ""
    model: str = ""
    steps_used: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    created_at: datetime
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    finding_count: int = 0


class ScanStepOut(ORMModel):
    id: str
    seq: int
    tool: str
    args: Dict[str, Any] = {}
    command: str
    status: str
    exit_code: Optional[int]
    output: str
    stderr: str
    duration_ms: int
    created_at: datetime


class ScanEventOut(ORMModel):
    id: str
    seq: int
    kind: str
    message: str
    payload: Dict[str, Any] = {}
    created_at: datetime


class ScanDetailOut(ScanOut):
    steps: List[ScanStepOut] = []
    events: List[ScanEventOut] = []
    report_md: Optional[str] = None
    snapshot: Dict[str, Any] = {}


class PatchBrief(ORMModel):
    id: str
    finding_id: str
    finding_title: str = ""
    version_no: int
    status: str
    summary: str
    reason: str
    files_changed: List[Dict[str, Any]] = []
    apply_check: str
    verification_state: str
    created_by: str = ""
    created_at: datetime
    accepted_at: Optional[datetime] = None
    decided_by: str = ""
    decision_note: str = ""
    verification_count: int = 0


class PatchDetailOut(PatchBrief):
    diff_text: str = ""
    apply_check_log: str = ""
    source_version_id: str
    model: str = ""
    verifications: List["VerificationOut"] = []


class FindingOut(ORMModel):
    id: str
    scan_id: str
    project_id: str
    title: str
    severity: str
    category: str
    status: str
    location: str
    summary: str
    impact: str
    conditions: List[str] = []
    remediation: str
    confidence: float
    verified: bool
    created_at: datetime
    updated_at: datetime
    decision_note: str = ""
    evidence_count: int = 0
    patch_count: int = 0
    source_version_id: Optional[str] = None
    source_matched: bool = False


class FindingDetailOut(FindingOut):
    evidence: List[Dict[str, Any]] = []
    source_matches: List["SourceMatchOut"] = []
    patches: List[PatchBrief] = []


class SourceMatchOut(ORMModel):
    id: str
    finding_id: str
    source_version_id: str
    path: str
    line_start: int
    line_end: int
    snippet: str
    method: str
    confidence: float
    created_at: datetime


class VerificationIn(BaseModel):
    test_name: str
    base_result: str = "unknown"
    patched_result: str = "unknown"
    environment: str = "local"
    tester: str = ""
    log_excerpt: str = ""


class VerificationOut(ORMModel):
    id: str
    patch_id: str
    finding_id: str
    test_name: str
    base_result: str
    patched_result: str
    environment: str
    tester: str
    log_excerpt: str
    created_at: datetime


class AssociateSourceIn(BaseModel):
    source_version_id: Optional[str] = None
    path: Optional[str] = None
    line_start: Optional[int] = None
    line_end: Optional[int] = None


class DecisionIn(BaseModel):
    note: str = ""


class PatchGenerateIn(BaseModel):
    source_version_id: Optional[str] = None
    instructions: str = ""


class ProviderSettingsIn(BaseModel):
    provider: str = "openai"
    base_url: str = "https://api.openai.com/v1"
    model: str = "gpt-4o-mini"
    api_key: Optional[str] = None
    temperature: float = 0.2
    max_tokens: int = 4096
    timeout_seconds: int = 120
    enable_exploitation: bool = True


class ProviderSettingsOut(BaseModel):
    provider: str
    base_url: str
    model: str
    api_key_masked: str = ""
    api_key_set: bool = False
    temperature: float
    max_tokens: int
    timeout_seconds: int
    enable_exploitation: bool
    updated_at: Optional[datetime] = None


class ToolOut(BaseModel):
    name: str
    display_name: str
    category: str
    description: str
    binary: str
    risk: str
    args_schema: List[Dict[str, Any]] = []
    available: Optional[bool] = None


class OverviewOut(BaseModel):
    scans: int
    findings_open: int
    findings_total: int
    patches_pending: int
    patches_accepted: int
    sources: int
    critical_high: int
    sandbox_mode: str
    sandbox_ready: bool
    model_configured: bool


class UsageCallDayOut(BaseModel):
    date: str
    calls: int


class UsageSummaryOut(BaseModel):
    total_tokens: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    calls: int = 0
    scan_calls: int = 0
    patch_calls: int = 0
    calls_7d: int = 0
    call_days: List[UsageCallDayOut] = []
    peak_day_tokens: int = 0
    peak_day: Optional[str] = None
    longest_task_seconds: int = 0
    longest_streak_days: int = 0
    current_streak_days: int = 0


class UsageDayOut(BaseModel):
    date: str
    tokens: int


class UsageActivityOut(BaseModel):
    start: str
    end: str
    days: List[UsageDayOut] = []


class UsageRecordOut(BaseModel):
    id: str
    created_at: datetime
    kind: str
    kind_label: str
    note: str
    model: str
    tokens_in: int
    tokens_out: int
    tokens_total: int


class UsageRecordsOut(BaseModel):
    total: int
    total_tokens: int
    items: List[UsageRecordOut] = []


PatchDetailOut.model_rebuild()
FindingDetailOut.model_rebuild()
