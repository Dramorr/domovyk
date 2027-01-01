// Стрічка сповіщень (дзвіночок у шапці): найновіше зверху.

import { useEffect } from "react";

import { api, type NotificationFeed } from "../api/client";
import { t } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { EmptyState, formatDateTime, Screen } from "../ui";

export function NotificationsScreen({
  onBack,
  onOpen,
  onRead,
}: {
  onBack: () => void;
  /** Перехід зі сповіщення: той самий deep link, що й у кнопці бота. */
  onOpen: (start: string) => void;
  /** Стрічку відкрили — непрочитаних більше немає. */
  onRead: () => void;
}) {
  const { data: feed, error } = useLiveData<NotificationFeed>(api.notifications, null, "feed");
  const items = feed?.items;

  // Стрічка на екрані — отже, прочитано, і те, що прийшло вже при ній.
  const unread = feed?.unread ?? 0;
  useEffect(() => {
    if (unread > 0) api.notificationsRead().then(onRead).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed]);

  return (
    <Screen onBack={onBack} title={t("ntf_feed_title")}>
      {error && <p className="error">{error}</p>}
      {!items && !error && <div className="skeleton" />}
      {items && items.length === 0 && (
        <EmptyState pose="sleep">
          <p>{t("ntf_feed_empty")}</p>
        </EmptyState>
      )}
      {items && items.length > 0 && (
        <div className="feed">
          {items.map((n) => {
            const body = (
              <>
                <span className="feed-mark" aria-hidden />
                <span className="feed-text">
                  {n.text}
                  <span className="feed-time">{formatDateTime(n.at)}</span>
                </span>
                {n.start && <Icon name="chevron" size={20} />}
              </>
            );
            const cls = `feed-item${n.read ? "" : " unread"}`;
            return n.start ? (
              <button key={n.id} type="button" className={cls} onClick={() => onOpen(n.start as string)}>
                {body}
              </button>
            ) : (
              <div key={n.id} className={cls}>
                {body}
              </div>
            );
          })}
        </div>
      )}
    </Screen>
  );
}
