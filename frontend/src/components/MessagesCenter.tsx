import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../api/client";
import type { AnnouncementItem, FeedbackItem } from "../api/types";
import { useAuth, useToast } from "../lib/context";
import { useAccount, type MessageTab } from "../lib/account";
import { formatDateTime } from "../lib/format";
import { DialogShell } from "./Modal";
import { AnimatedList } from "./reactbits";

function StatusPill({ status, label }: { status: string; label: string }) {
  return <span className={`msg-status msg-status--${status}`}>{label}</span>;
}

function EmptyState({ icon, title, desc }: { icon: "bell" | "chat"; title: string; desc: string }) {
  return (
    <div className="msg-empty">
      <span className="msg-empty-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          {icon === "bell" ? (
            <>
              <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" />
              <path d="M10 20a2 2 0 0 0 4 0" />
            </>
          ) : (
            <>
              <path d="M4 5h16v11H9l-5 4z" />
              <path d="M8 9h8M8 12h5" />
            </>
          )}
        </svg>
      </span>
      <strong>{title}</strong>
      <p>{desc}</p>
    </div>
  );
}

export function MessagesCenter({ onOpenAdmin }: { onOpenAdmin: () => void }) {
  const { user } = useAuth();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const {
    messagesOpen,
    messageTab,
    openMessages,
    closeMessages,
    overview,
    t,
    language,
    refreshAccount,
  } = useAccount();
  const [selectedAnnouncement, setSelectedAnnouncement] = useState<AnnouncementItem | null>(null);
  const [selectedFeedbackId, setSelectedFeedbackId] = useState<string>("");
  const userId = user?.id ?? "";

  const announcementsQuery = useQuery({
    queryKey: ["notifications", userId],
    queryFn: api.notifications.announcements,
    enabled: Boolean(user) && messagesOpen,
    staleTime: 5_000,
  });
  const feedbackQuery = useQuery({
    queryKey: ["feedback-mine", userId],
    queryFn: api.feedback.mine,
    enabled: Boolean(user) && messagesOpen,
    staleTime: 5_000,
  });

  const announcements = announcementsQuery.data ?? [];
  const mine = feedbackQuery.data ?? [];
  const selectedFeedback = useMemo(
    () => mine.find((item) => item.id === selectedFeedbackId) ?? null,
    [mine, selectedFeedbackId],
  );

  // 关闭或切换标签时回到列表，避免再次打开时停留在旧详情。
  useEffect(() => {
    if (!messagesOpen) {
      setSelectedAnnouncement(null);
      setSelectedFeedbackId("");
    }
  }, [messagesOpen]);
  useEffect(() => {
    setSelectedAnnouncement(null);
    setSelectedFeedbackId("");
  }, [messageTab]);

  const markAnnouncementRead = useMutation({
    mutationFn: (id: string) => api.notifications.markRead(id),
    onSuccess: async (_data, id) => {
      queryClient.setQueryData<AnnouncementItem[]>(["notifications", userId], (old) =>
        (old ?? []).map((item) => (item.id === id ? { ...item, read: true } : item)),
      );
      setSelectedAnnouncement((prev) => (prev && prev.id === id ? { ...prev, read: true } : prev));
      await refreshAccount();
    },
    onError: (error) => {
      push(error instanceof ApiError ? error.message : t("msg.read_error"), "error");
    },
  });

  const markFeedbackRead = useMutation({
    mutationFn: (id: string) => api.feedback.markRead(id),
    onSuccess: async (data, id) => {
      queryClient.setQueryData<FeedbackItem[]>(["feedback-mine", userId], (old) =>
        (old ?? []).map((item) => (item.id === id ? { ...item, unread: false, replies: data.replies } : item)),
      );
      await refreshAccount();
    },
  });

  const markAllRead = useMutation({
    mutationFn: () => api.notifications.markAllRead(),
    onSuccess: async () => {
      queryClient.setQueryData<AnnouncementItem[]>(["notifications", userId], (old) =>
        (old ?? []).map((item) => ({ ...item, read: true })),
      );
      queryClient.setQueryData<FeedbackItem[]>(["feedback-mine", userId], (old) =>
        (old ?? []).map((item) => ({ ...item, unread: false })),
      );
      await Promise.all([refreshAccount(), queryClient.invalidateQueries({ queryKey: ["feedback-mine", userId] })]);
      push(t("msg.all_read_done"), "success");
    },
    onError: (error) => {
      push(error instanceof ApiError ? error.message : t("msg.read_error"), "error");
    },
  });

  const openAnnouncement = (item: AnnouncementItem) => {
    setSelectedAnnouncement(item);
    if (!item.read) markAnnouncementRead.mutate(item.id);
  };

  const openFeedback = (item: FeedbackItem) => {
    setSelectedFeedbackId(item.id);
    if (item.unread) markFeedbackRead.mutate(item.id);
  };

  const systemUnread = announcements.filter((item) => !item.read).length;
  const ownUnread = mine.filter((item) => item.unread).length;
  const hasUnread = systemUnread + ownUnread > 0;
  const loading = messageTab === "system" ? announcementsQuery.isLoading : feedbackQuery.isLoading;

  const renderSystemList = () => {
    if (announcementsQuery.isLoading) {
      return <div className="msg-loading">{t("msg.loading")}</div>;
    }
    if (announcementsQuery.isError) {
      return (
        <div className="msg-error">
          <p>{t("profile.points_load_failed")}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void announcementsQuery.refetch()}>
            {t("common.retry")}
          </button>
        </div>
      );
    }
    if (!announcements.length) {
      return (
        <EmptyState
          icon="bell"
          title={t("notifications.system_empty_title")}
          desc={t("notifications.system_empty_desc")}
        />
      );
    }
    return (
      <AnimatedList
        className="msg-list"
        items={announcements}
        getKey={(item) => item.id}
        renderItem={(item) => (
          <button
            type="button"
            className={`msg-card ${item.read ? "" : "unread"}`}
            onClick={() => openAnnouncement(item)}
          >
            <span className="msg-card-top">
              <span className="msg-unread-dot" aria-hidden="true" />
              <span className="msg-card-title">{item.title}</span>
              <span className="msg-card-time">{formatDateTime(item.published_at ?? item.created_at, language)}</span>
            </span>
            <span className="msg-card-preview">{item.body}</span>
            <span className="msg-card-meta">
              <span>{t("notifications.system_label")}</span>
              {!item.read ? <span className="msg-unread-tag">{t("notifications.unread")}</span> : null}
            </span>
          </button>
        )}
      />
    );
  };

  const renderAnnouncementDetail = (item: AnnouncementItem) => (
    <div className="msg-detail">
      <button type="button" className="msg-back" onClick={() => setSelectedAnnouncement(null)} data-autofocus>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" />
        </svg>
        {t("notifications.detail_back")}
      </button>
      <div className="msg-detail-head">
        <span className="msg-detail-kind">{t("notifications.system_label")}</span>
        <h3>{item.title}</h3>
        <span className="msg-detail-time">{formatDateTime(item.published_at ?? item.created_at, language)}</span>
      </div>
      <div className="msg-detail-body">{item.body || "—"}</div>
      {!item.read ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => markAnnouncementRead.mutate(item.id)}
        >
          {t("notifications.mark_read_one")}
        </button>
      ) : null}
    </div>
  );

  const renderFeedbackList = () => {
    if (feedbackQuery.isLoading) {
      return <div className="msg-loading">{t("msg.loading")}</div>;
    }
    if (feedbackQuery.isError) {
      return (
        <div className="msg-error">
          <p>{t("profile.points_load_failed")}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void feedbackQuery.refetch()}>
            {t("common.retry")}
          </button>
        </div>
      );
    }
    if (!mine.length) {
      return (
        <EmptyState
          icon="chat"
          title={t("notifications.feedback_empty_title")}
          desc={t("notifications.feedback_empty_desc")}
        />
      );
    }
    return (
      <AnimatedList
        className="msg-list"
        items={mine}
        getKey={(item) => item.id}
        renderItem={(item) => (
          <button
            type="button"
            className={`msg-card ${item.unread ? "unread" : ""}`}
            onClick={() => openFeedback(item)}
          >
            <span className="msg-card-top">
              <span className="msg-unread-dot" aria-hidden="true" />
              <span className="msg-card-title">{item.title}</span>
              <StatusPill status={item.status} label={t(`notifications.status.${item.status}`)} />
            </span>
            <span className="msg-card-preview">{item.body}</span>
            <span className="msg-card-meta">
              <span>{t(`notifications.kind.${item.kind}`)}</span>
              <span>·</span>
              <span>{formatDateTime(item.updated_at, language)}</span>
              {item.replies.length ? (
                <span className="msg-reply-count">{item.replies.length} {t("notifications.admin_reply")}</span>
              ) : null}
            </span>
          </button>
        )}
      />
    );
  };

  const renderFeedbackDetail = (item: FeedbackItem) => (
    <div className="msg-detail">
      <button type="button" className="msg-back" onClick={() => setSelectedFeedbackId("")} data-autofocus>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" />
        </svg>
        {t("notifications.detail_back")}
      </button>
      <div className="msg-detail-head">
        <div className="msg-detail-tags">
          <span className="msg-detail-kind">{t(`notifications.kind.${item.kind}`)}</span>
          <StatusPill status={item.status} label={t(`notifications.status.${item.status}`)} />
        </div>
        <h3>{item.title}</h3>
        <span className="msg-detail-time">
          {t("notifications.submitted_at", { time: formatDateTime(item.created_at, language) })}
        </span>
      </div>
      <div className="msg-detail-page">
        <span>{t("notifications.page")}</span>
        <code>{item.page_path || "—"}</code>
      </div>
      <div className="msg-detail-body">{item.body}</div>

      <div className="msg-thread">
        <div className="msg-thread-title">{t("notifications.admin_reply")}</div>
        {item.replies.length ? (
          <ol className="msg-thread-list">
            {item.replies.map((reply) => (
              <li key={reply.id} className="msg-reply">
                <div className="msg-reply-head">
                  <span className="msg-reply-author">{t("notifications.reply_label")}</span>
                  <span className="msg-reply-time">{formatDateTime(reply.created_at, language)}</span>
                </div>
                <p>{reply.body}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="msg-no-replies">{t("notifications.no_replies")}</p>
        )}
      </div>
    </div>
  );

  const tabs: { key: MessageTab; label: string; unread: number }[] = [
    { key: "system", label: t("notifications.tab_system"), unread: systemUnread },
    { key: "feedback", label: t("notifications.tab_feedback"), unread: ownUnread },
  ];

  return (
    <DialogShell
      open={messagesOpen}
      onClose={closeMessages}
      className="messages-dialog"
      labelledBy="messages-title"
      initialFocusSelector="[data-autofocus]"
      duration={200}
    >
      <div className="messages-head">
        <div className="dialog-title-group">
          <h2 id="messages-title">{t("notifications.title")}</h2>
          <p className="dialog-subtitle">{t("msg.panel_subtitle")}</p>
        </div>
        <div className="messages-head-actions">
          {hasUnread ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => markAllRead.mutate()}
              disabled={markAllRead.isPending}
            >
              {t("notifications.mark_all_read")}
            </button>
          ) : null}
          <button type="button" className="dialog-close" onClick={closeMessages} aria-label={t("common.close")} data-autofocus>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M5 5l14 14M19 5 5 19" />
            </svg>
          </button>
        </div>
      </div>

      <div className="messages-tabs" role="tablist" aria-label={t("notifications.title")}>
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={messageTab === tab.key}
            className={`messages-tab ${messageTab === tab.key ? "active" : ""}`}
            onClick={() => openMessages(tab.key)}
          >
            {tab.label}
            {tab.unread > 0 ? <span className="messages-tab-badge">{tab.unread}</span> : null}
          </button>
        ))}
      </div>

      {overview?.is_admin ? (
        <div className="messages-admin-hint">
          <span>{t("notifications.admin_hint")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenAdmin}>
            {t("notifications.open_settings_admin")}
          </button>
        </div>
      ) : null}

      <div className="messages-body">
        {loading ? <div className="msg-loading">{t("msg.loading")}</div> : null}
        {!loading && messageTab === "system" ? (
          selectedAnnouncement ? (
            renderAnnouncementDetail(selectedAnnouncement)
          ) : (
            renderSystemList()
          )
        ) : null}
        {!loading && messageTab === "feedback" ? (
          selectedFeedback ? (
            renderFeedbackDetail(selectedFeedback)
          ) : (
            renderFeedbackList()
          )
        ) : null}
      </div>
    </DialogShell>
  );
}
