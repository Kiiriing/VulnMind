from __future__ import annotations

from datetime import datetime
import re
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserOut(ORMModel):
    id: str
    email: str
    name: str
    avatar: str = ""
    tier: str = "free"
    is_admin: bool = False


AVATAR_DATA_URL = re.compile(r"^data:image/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$")
AVATAR_MAX_MB = 5
AVATAR_MAX_CHARS = int(AVATAR_MAX_MB * 1024 * 1024 * 4 / 3) + 256


class ProfileUpdateIn(BaseModel):
    name: Optional[str] = Field(default=None, max_length=60)
    avatar: Optional[str] = None

    @field_validator("avatar")
    @classmethod
    def _check_avatar(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if value == "":
            return ""
        if len(value) > AVATAR_MAX_CHARS:
            raise ValueError("头像图片过大，请更换更小的图片")
        if not AVATAR_DATA_URL.match(value):
            raise ValueError("头像仅支持 PNG、JPEG、WebP 或 GIF 图片")
        return value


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
    favorite_model: Optional[str] = None
    favorite_model_calls: int = 0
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
    scan_id: Optional[str] = None
    project_id: Optional[str] = None
    project_name: str = ""
    objective: str = ""
    source: str = "personal"
    points_cost: int = 0
    source_origin: str = "recorded"
    metering_status: str = "registered"
    operation_type: str = ""


class UsageRecordsOut(BaseModel):
    total: int
    total_tokens: int
    items: List[UsageRecordOut] = []
    period_start: str = ""
    period_end_exclusive: str = ""
    timezone: str = ""
    returned: int = 0
    has_more: bool = False
    tokens_in: int = 0
    tokens_out: int = 0


class AccountPreferencesOut(BaseModel):
    language: str = "zh"
    theme: str = ""
    pet_visible: bool = True
    pet_interactive: bool = True
    reduce_motion: bool = False
    restore_last_page: bool = True
    notify_system: bool = True
    notify_feedback: bool = True


class AccountPreferencesIn(BaseModel):
    language: Optional[str] = None
    theme: Optional[str] = None
    pet_visible: Optional[bool] = None
    pet_interactive: Optional[bool] = None
    reduce_motion: Optional[bool] = None
    restore_last_page: Optional[bool] = None
    notify_system: Optional[bool] = None
    notify_feedback: Optional[bool] = None

    @field_validator("language")
    @classmethod
    def _check_language(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if value not in ("zh", "en"):
            raise ValueError("仅支持简体中文与 English")
        return value

    @field_validator("theme")
    @classmethod
    def _check_theme(cls, value: Optional[str]) -> Optional[str]:
        if value is None or value == "":
            return value
        if value not in ("dark", "light"):
            raise ValueError("主题仅支持暗色或亮色")
        return value


class PointsStatusOut(BaseModel):
    balance: int = 0
    checked_in_today: bool = False
    reward: int = 50
    today: str = ""


class PointsLedgerOut(BaseModel):
    id: str
    delta: int
    balance_after: int
    reason: str
    ref_id: Optional[str] = None
    model: str = ""
    note: str = ""
    tokens_in: int = 0
    tokens_out: int = 0
    created_at: datetime


class PointsOverviewOut(PointsStatusOut):
    ledger: List[PointsLedgerOut] = []


class PointsLedgerPageOut(BaseModel):
    total: int = 0
    balance: int = 0
    items: List[PointsLedgerOut] = []


class PointsGrantOut(BaseModel):
    id: str
    reason: str
    amount: int = 0
    remaining: int = 0
    status: str = "active"
    ref_id: Optional[str] = None
    note: str = ""
    granted_at: datetime
    expires_at: Optional[datetime] = None
    expired_at: Optional[datetime] = None


class PointsGrantPageOut(BaseModel):
    total: int = 0
    items: List[PointsGrantOut] = []


class CheckinOut(PointsStatusOut):
    reward: int = 50
    already_checked_in: bool = False
    balance: int = 0
    ledger_item: Optional[PointsLedgerOut] = None


class PlatformModelUserOut(BaseModel):
    id: str
    display_name: str
    model_id: str
    min_tier: str
    tier_label: str = ""
    locked: bool = False
    description: str = ""
    points_per_1k: float = 1


class PlatformModelAdminOut(BaseModel):
    id: str
    display_name: str
    model_id: str
    base_url: str
    api_key_masked: str = ""
    api_key_set: bool = False
    min_tier: str = "free"
    tier_label: str = ""
    enabled: bool = True
    points_per_1k: float = 1
    is_locked: bool = False
    description: str = ""
    sort_order: int = 0
    created_at: datetime
    updated_at: datetime


class PlatformModelIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=120)
    model_id: str = Field(min_length=1, max_length=200)
    base_url: str = Field(default="https://api.openai.com/v1", max_length=500)
    api_key: Optional[str] = None
    min_tier: str = "free"
    enabled: bool = True
    points_per_1k: float = Field(default=1, ge=0.01, le=1000)
    description: str = ""
    sort_order: int = 0

    @field_validator("points_per_1k")
    @classmethod
    def _check_points_rate(cls, value: float) -> float:
        rounded = round(float(value), 2)
        if rounded < 0.01 or rounded > 1000:
            raise ValueError("积分费率需在 0.01 到 1000 之间")
        return rounded

    @field_validator("min_tier")
    @classmethod
    def _check_tier(cls, value: str) -> str:
        if value not in ("free", "plus", "pro"):
            raise ValueError("会员等级无效")
        return value


class TierOut(BaseModel):
    key: str
    label: str
    current: bool = False
    open: bool = False
    models: List[str] = []


class ModelStatusOut(BaseModel):
    effective_source: str = "none"
    configured: bool = False
    label: str = ""
    reason: str = ""
    builtin_model_id: Optional[str] = None
    builtin_model_name: str = ""
    personal_configured: bool = False
    personal_model: str = ""


class AccountOverviewOut(BaseModel):
    user: UserOut
    tier: str = "free"
    tier_label: str = "免费"
    is_admin: bool = False
    points: PointsStatusOut
    preferences: AccountPreferencesOut
    model: ModelStatusOut
    models: List[PlatformModelUserOut] = []
    tiers: List[TierOut] = []


class AccountModelSourceIn(BaseModel):
    source: str
    builtin_model_id: Optional[str] = None
    model_id: Optional[str] = None

    @field_validator("source")
    @classmethod
    def _check_source(cls, value: str) -> str:
        if value not in ("builtin", "personal"):
            raise ValueError("模型来源无效")
        return value


class AnnouncementUserOut(BaseModel):
    id: str
    title: str
    body: str = ""
    published_at: Optional[datetime] = None
    created_at: datetime
    read: bool = False


class AnnouncementAdminOut(ORMModel):
    id: str
    title: str
    body: str = ""
    status: str
    created_by: str = ""
    created_at: datetime
    updated_at: datetime
    published_at: Optional[datetime] = None


class AnnouncementIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = ""


class NotificationEventOut(BaseModel):
    id: str
    occurred_at: Optional[datetime] = None
    unread: bool = False


class NotificationSummaryOut(BaseModel):
    system_unread: int = 0
    feedback_unread: int = 0
    unread_total: int = 0
    admin_pending_feedback: int = 0
    latest_announcement: Optional[NotificationEventOut] = None
    latest_owner_reply: Optional[NotificationEventOut] = None


class PetPreferencesOut(BaseModel):
    speech_enabled: bool = True
    message_enabled: bool = True
    rest_enabled: bool = True
    roam_enabled: bool = True


class PetPreferencesIn(BaseModel):
    speech_enabled: Optional[bool] = None
    message_enabled: Optional[bool] = None
    rest_enabled: Optional[bool] = None
    roam_enabled: Optional[bool] = None


class PetTodayOut(BaseModel):
    day: str = ""
    checked_in: bool = False
    first_interaction: bool = False
    used: Dict[str, int] = {}
    earned: int = 0


class PetSnapshotOut(BaseModel):
    nickname: str = "Pip"
    revision: int = 1
    affinity: int = 0
    level: int = 1
    next_threshold: Optional[int] = 20
    today: PetTodayOut = Field(default_factory=PetTodayOut)
    preferences: PetPreferencesOut = Field(default_factory=PetPreferencesOut)
    equipment: Dict[str, str] = Field(default_factory=dict)
    unlocked: List[str] = Field(default_factory=list)


class PetPatchIn(BaseModel):
    revision: int = 1
    nickname: Optional[str] = None
    preferences: Optional[PetPreferencesIn] = None


class PetEquipmentIn(BaseModel):
    revision: int = 1
    equipment: Dict[str, str] = {}


class PetInteractIn(BaseModel):
    event_id: str = Field(min_length=1, max_length=64)
    action: str = Field(min_length=1, max_length=12)
    expected_day: str = Field(min_length=1, max_length=10)


class InteractionResultOut(BaseModel):
    event_id: str
    action: str
    replayed: bool = False
    capped: bool = False
    delta: int = 0
    first_delta: int = 0
    newly_unlocked: List[str] = Field(default_factory=list)
    snapshot: PetSnapshotOut


class FeedbackCreateIn(BaseModel):
    kind: str = "bug"
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=4000)
    page_path: str = Field(default="", max_length=300)

    @field_validator("kind")
    @classmethod
    def _check_kind(cls, value: str) -> str:
        if value not in ("bug", "suggestion", "other"):
            raise ValueError("反馈类型无效")
        return value


class FeedbackReplyOut(ORMModel):
    id: str
    author_id: str = ""
    author_role: str = "admin"
    body: str = ""
    created_at: datetime


class FeedbackOut(BaseModel):
    id: str
    owner_id: str
    kind: str
    title: str
    body: str
    page_path: str = ""
    status: str
    created_at: datetime
    updated_at: datetime
    unread: bool = False
    replies: List[FeedbackReplyOut] = []


class FeedbackAdminOut(FeedbackOut):
    owner_email: str = ""
    owner_name: str = ""


class FeedbackStatusIn(BaseModel):
    status: str

    @field_validator("status")
    @classmethod
    def _check_status(cls, value: str) -> str:
        if value not in ("pending", "in_progress", "resolved"):
            raise ValueError("无效的反馈状态")
        return value


class FeedbackReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


PatchDetailOut.model_rebuild()
FindingDetailOut.model_rebuild()
