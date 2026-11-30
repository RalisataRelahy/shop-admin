import { useCallback, useEffect, useMemo, useState } from "react";
import "./NotificationsScreen.css";
import { supabase } from "../../../supabase/config";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { Trash2 } from "lucide-react";

type NotificationType = "promotion" | "nouveauté" | "information";
type NotificationAudience = "tous" | "nouveaux";

interface NotificationDraft {
  title: string;
  message: string;
  type: NotificationType;
  audience: NotificationAudience;
}

// Ligne brute telle que stockée dans la table `notification` de Supabase
interface NotificationRow {
  id: number;
  user_id: string;
  title: string;
  body: string;
  type: string;
  is_read: boolean;
  created_at: string;
}

// Une "campagne" = un envoi groupé, reconstitué à partir de plusieurs lignes
// (une ligne par destinataire) ayant le même titre/message/type envoyés à la même minute.
interface NotificationCampaign {
  key: string;
  notificationIds: number[];
  title: string;
  message: string;
  type: string;
  sentAt: string;
  recipientCount: number;
  readCount: number;
}

const DRAFTS_STORAGE_KEY = "shop-admin-notification-drafts";

const defaultDraft: NotificationDraft = {
  title: "Offre spéciale du week-end",
  message:
    "Profitez de -20% sur vos plats préférés jusqu'à dimanche. Commandez maintenant pour savourer une offre limitée.",
  type: "promotion",
  audience: "tous",
};

const audienceLabel: Record<NotificationAudience, string> = {
  tous: "Tous les clients",
  nouveaux: "Nouveaux clients",
};

const typeLabel: Record<string, string> = {
  promotion: "Promotion",
  nouveaute: "Nouvelle offre",
  information: "Information",
};

// Regroupe les lignes individuelles (une par user_id) en "campagnes"
// en se basant sur titre + type + minute d'envoi.
function groupRowsIntoCampaigns(rows: NotificationRow[]): NotificationCampaign[] {
  const groups = new Map<string, NotificationCampaign>();

  for (const row of rows) {
    const minuteBucket = row.created_at.slice(0, 16); // yyyy-MM-ddTHH:mm
    const key = `${row.title}__${row.type}__${minuteBucket}`;

    const existing = groups.get(key);
    if (existing) {
      existing.notificationIds.push(row.id);
      existing.recipientCount += 1;
      if (row.is_read) existing.readCount += 1;
      if (row.created_at < existing.sentAt) existing.sentAt = row.created_at;
    } else {
      groups.set(key, {
        key,
        notificationIds: [row.id],
        title: row.title,
        message: row.body,
        type: row.type,
        sentAt: row.created_at,
        recipientCount: 1,
        readCount: row.is_read ? 1 : 0,
      });
    }
  }

  return Array.from(groups.values()).sort(
    (a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime()
  );
}

export default function NotificationsScreen() {
  const [draft, setDraft] = useState<NotificationDraft>(defaultDraft);
  const [drafts, setDrafts] = useState<NotificationDraft[]>(() => {
    try {
      const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as NotificationDraft[]) : [];
    } catch {
      return [];
    }
  });
  const [campaigns, setCampaigns] = useState<NotificationCampaign[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [clientCount, setClientCount] = useState(0);
  const [loadingClientCount, setLoadingClientCount] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingCampaignKey, setDeletingCampaignKey] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<string>("");

  useEffect(() => {
    localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
  }, [drafts]);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    setHistoryError(null);

    const { data, error } = await supabase
      .from("notifications")
      .select("id, user_id, title, body, type, is_read, created_at")
      .order("created_at", { ascending: false })
      .eq("type","promotion")
      .limit(500);

    if (error) {
      setHistoryError(error.message);
      setLoadingHistory(false);
      return;
    }

    setCampaigns(groupRowsIntoCampaigns((data ?? []) as NotificationRow[]));
    setLoadingHistory(false);
  }, []);

  const loadClientCount = useCallback(async () => {
    setLoadingClientCount(true);
    const { count, error } = await supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", "client");

    if (error) {
      setHistoryError(`Impossible de compter les clients : ${error.message}`);
    } else {
      setClientCount(count ?? 0);
    }
    setLoadingClientCount(false);
  }, []);

  useEffect(() => {
    loadHistory();
    loadClientCount();
  }, [loadHistory, loadClientCount]);

  const recipientCount = useMemo(() => clientCount, [clientCount]);

  const updateDraft = <K extends keyof NotificationDraft>(field: K, value: NotificationDraft[K]) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const saveAsDraft = () => {
    setDrafts((current) => [draft, ...current]);
    setLastAction("Brouillon enregistré localement.");
  };

  const removeDraft = (index: number) => {
    setDrafts((current) => current.filter((_, i) => i !== index));
  };

  const deleteCampaign = async (campaign: NotificationCampaign) => {
    if (!window.confirm(`Supprimer la campagne « ${campaign.title} » et ses notifications ?`)) return;

    setDeletingCampaignKey(campaign.key);
    const previousCampaigns = campaigns;
    setCampaigns((current) => current.filter((item) => item.key !== campaign.key));

    const { error } = await supabase.from("notifications").delete().in("id", campaign.notificationIds);
    if (error) {
      setCampaigns(previousCampaigns);
      setHistoryError(`Impossible de supprimer la campagne : ${error.message}`);
      setDeletingCampaignKey(null);
      return;
    }

    setLastAction("Campagne supprimée.");
    setDeletingCampaignKey(null);
  };

  const sendNotification = async () => {
    if (!draft.title.trim()) {
      setLastAction("Veuillez saisir un titre.");
      return;
    }
    if (!draft.message.trim()) {
      setLastAction("Veuillez saisir un message.");
      return;
    }

    setSaving(true);

    try {
      const { data, error } = await supabase.functions.invoke("send-custom-notification", {
        body: {
          title: draft.title.trim(),
          body: draft.message.trim(),
          type: draft.type,
          audiance:draft.audience,
        },
      });

      if (error) throw error;
      if (!data?.success) {
        throw new Error(data?.error || "Erreur lors de l'envoi");
      }

      setLastAction(
        `Notification envoyée avec succès à ${data.total_users ?? recipientCount} client(s)${
          data.success_count != null ? ` sur ${data.success_count} appareil(s)` : ""
        }.`
      );

      // Recharge l'historique depuis la table `notification` pour refléter l'envoi réel
      await loadHistory();
    } catch (error) {
      console.error("Erreur lors de l'envoi de la notification :", error);
      if (error instanceof FunctionsHttpError) {
        const errorData = await error.context.json();
        console.error("Erreur Edge Function :", errorData);
      }
      setLastAction(
        error instanceof Error ? error.message : "Erreur lors de l'envoi de la notification."
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="notif-page">
      <div className="notif-container">
        <header className="notif-header">
          <div>
            <p className="notif-kicker">Marketing client</p>
            <h1 className="notif-title">Gestion des notifications</h1>
          </div>
          <button className="notif-btn-primary" onClick={sendNotification} disabled={saving}>
            {saving ? "Envoi..." : "Envoyer maintenant"}
          </button>
        </header>

        {lastAction && <div className="notif-success">{lastAction}</div>}

        <div className="notif-layout">
          <section className="notif-panel">
            <h2>Créer une campagne</h2>

            <div className="notif-grid">
              <label className="notif-field">
                <span>Type</span>
                <select
                  value={draft.type}
                  onChange={(e) => updateDraft("type", e.target.value as NotificationType)}
                >
                  <option value="promotion">Promotion</option>
                  <option value="nouveaute">Nouvelle offre</option>
                  <option value="information">Information</option>
                </select>
              </label>

              <label className="notif-field">
                <span>Audience</span>
                <select
                  value={draft.audience}
                  onChange={(e) => updateDraft("audience", e.target.value as NotificationAudience)}
                >
                  <option value="tous">Tous les clients</option>
        
                  <option value="nouveaux">Nouveaux clients</option>
                </select>
              </label>
            </div>

            <label className="notif-field">
              <span>Titre</span>
              <input
                value={draft.title}
                onChange={(e) => updateDraft("title", e.target.value)}
                placeholder="Ex. Offre du week-end"
              />
            </label>

            <label className="notif-field">
              <span>Message</span>
              <textarea
                value={draft.message}
                onChange={(e) => updateDraft("message", e.target.value)}
                rows={5}
                placeholder="Rédigez votre message..."
              />
            </label>

            <div className="notif-field">
              <span>Destinataires estimés</span>
              <div className="notif-metric">
                {loadingClientCount ? "Calcul en cours..." : `${recipientCount} clients inscrits`}
              </div>
            </div>

            <div className="notif-actions">
              <button className="notif-btn-secondary" onClick={saveAsDraft} disabled={saving}>
                Enregistrer comme brouillon
              </button>
              <button className="notif-btn-primary" onClick={sendNotification} disabled={saving}>
                Envoyer
              </button>
            </div>
          </section>

          <aside className="notif-panel preview-panel">
            <h2>Prévisualisation</h2>

            <div className="notif-preview-card">
              <span className={`notif-tag notif-tag-${draft.type}`}>{typeLabel[draft.type]}</span>
              <h3>{draft.title || "Titre de votre notification"}</h3>
              <p>{draft.message || "Votre message personnalisé ici..."}</p>
            </div>

            <div className="notif-summary">
              <div>
                <span>Audience</span>
                <strong>{audienceLabel[draft.audience]}</strong>
              </div>
              <div>
                <span>Destinataires estimés</span>
                <strong>{recipientCount}</strong>
              </div>
            </div>
          </aside>
        </div>

        {drafts.length > 0 && (
          <section className="notif-panel">
            <div className="notif-history-header">
              <h2>Brouillons</h2>
              <span>{drafts.length} éléments</span>
            </div>
            <div className="notif-list">
              {drafts.map((d, i) => (
                <article key={i} className="notif-item">
                  <div className="notif-item-header">
                    <div>
                      <span className={`notif-tag notif-tag-${d.type}`}>{typeLabel[d.type]}</span>
                      <h3>{d.title}</h3>
                    </div>
                    <button className="notif-btn-secondary" onClick={() => removeDraft(i)}>
                      Supprimer
                    </button>
                  </div>
                  <p>{d.message}</p>
                </article>
              ))}
            </div>
          </section>
        )}

        <section className="notif-panel">
          <div className="notif-history-header">
            <h2>Campagnes envoyées</h2>
            <span>{campaigns.length} éléments</span>
          </div>

          {loadingHistory && <p>Chargement de l'historique...</p>}
          {historyError && <p className="notif-error">Erreur : {historyError}</p>}

          <div className="notif-list">
            {campaigns.map((campaign) => (
              <article key={campaign.key} className="notif-item">
                <div className="notif-item-header">
                  <div>
                    <span className={`notif-tag notif-tag-${campaign.type}`}>
                      {typeLabel[campaign.type] ?? campaign.type}
                    </span>
                    <h3>{campaign.title}</h3>
                  </div>
                  <div className="notif-item-actions">
                    <span className="notif-status notif-status-envoyee">Envoyée</span>
                    <button
                      className="notif-btn-danger"
                      onClick={() => void deleteCampaign(campaign)}
                      disabled={deletingCampaignKey === campaign.key}
                      aria-label={`Supprimer la campagne ${campaign.title}`}
                      title="Supprimer la campagne"
                    >
                      <Trash2 size={16} />
                      {deletingCampaignKey === campaign.key ? "Suppression..." : "Supprimer"}
                    </button>
                  </div>
                </div>

                <p>{campaign.message}</p>

                <div className="notif-meta">
                  <span>{campaign.recipientCount} destinataires</span>
                  <span>{campaign.readCount} lue(s)</span>
                  <span>{new Date(campaign.sentAt).toLocaleString("fr-FR")}</span>
                </div>
              </article>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}