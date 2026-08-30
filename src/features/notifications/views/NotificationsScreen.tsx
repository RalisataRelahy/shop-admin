import { useEffect, useMemo, useState } from "react";
import "./NotificationsScreen.css";

type NotificationType = "promotion" | "nouveaute" | "personnalise";
type NotificationAudience = "tous" | "fideles" | "nouveaux" | "inactifs" | "segment";
type NotificationStatus = "brouillon" | "envoyee";

interface NotificationDraft {
  title: string;
  message: string;
  type: NotificationType;
  audience: NotificationAudience;
  channelEmail: boolean;
  channelPush: boolean;
  channelSms: boolean;
  ctaLabel: string;
  ctaUrl: string;
  priority: "faible" | "normale" | "haute";
}

interface NotificationCampaign {
  id: number;
  title: string;
  message: string;
  type: NotificationType;
  audience: NotificationAudience;
  channels: string[];
  ctaLabel: string;
  ctaUrl: string;
  priority: string;
  status: NotificationStatus;
  sentAt: string;
  recipientCount: number;
}

const STORAGE_KEY = "shop-admin-notifications";

const defaultDraft: NotificationDraft = {
  title: "Offre spéciale du week-end",
  message:
    "Profitez de -20% sur vos plats préférés jusqu’à dimanche. Commandez maintenant pour savourer une offre limitée.",
  type: "promotion",
  audience: "tous",
  channelEmail: true,
  channelPush: true,
  channelSms: false,
  ctaLabel: "Commander",
  ctaUrl: "/menu",
  priority: "haute",
};

const seededCampaigns: NotificationCampaign[] = [
  {
    id: 1,
    title: "Promotion déjeuner",
    message: "-15% sur les menus du midi pour nos clients fidèles.",
    type: "promotion",
    audience: "fideles",
    channels: ["email", "push"],
    ctaLabel: "Voir l’offre",
    ctaUrl: "/menu",
    priority: "normale",
    status: "envoyee",
    sentAt: "2026-08-27T09:30:00",
    recipientCount: 214,
  },
  {
    id: 2,
    title: "Nouveau menu signature",
    message: "Découvrez notre nouvelle recette inspirée des saveurs locales.",
    type: "nouveaute",
    audience: "nouveaux",
    channels: ["push"],
    ctaLabel: "Découvrir",
    ctaUrl: "/menu",
    priority: "haute",
    status: "brouillon",
    sentAt: "2026-08-24T16:00:00",
    recipientCount: 86,
  },
];

const audienceLabel: Record<NotificationAudience, string> = {
  tous: "Tous les clients",
  fideles: "Clients fidèles",
  nouveaux: "Nouveaux clients",
  inactifs: "Clients inactifs",
  segment: "Segment personnalisé",
};

const typeLabel: Record<NotificationType, string> = {
  promotion: "Promotion",
  nouveaute: "Nouvelle offre",
  personnalise: "Personnalisé",
};

const countByAudience: Record<NotificationAudience, number> = {
  tous: 1248,
  fideles: 412,
  nouveaux: 180,
  inactifs: 76,
  segment: 264,
};

export default function NotificationsScreen() {
  const [draft, setDraft] = useState<NotificationDraft>(defaultDraft);
  const [campaigns, setCampaigns] = useState<NotificationCampaign[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as NotificationCampaign[]) : seededCampaigns;
    } catch {
      return seededCampaigns;
    }
  });
  const [saving, setSaving] = useState(false);
  const [lastAction, setLastAction] = useState<string>("");

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(campaigns));
  }, [campaigns]);

  const recipientCount = useMemo(() => countByAudience[draft.audience], [draft.audience]);

  const channelsEnabled = [
    draft.channelEmail ? "Email" : null,
    draft.channelPush ? "Push" : null,
    draft.channelSms ? "SMS" : null,
  ].filter(Boolean) as string[];

  const updateDraft = <K extends keyof NotificationDraft>(field: K, value: NotificationDraft[K]) => {
    setDraft((current) => ({
      ...current,
      [field]: value,
    }));
  };

  const saveAsDraft = () => {
    setSaving(true);
    const campaign: NotificationCampaign = {
      id: Date.now(),
      title: draft.title.trim() || "Notification sans titre",
      message: draft.message.trim() || "Votre message personnalisé",
      type: draft.type,
      audience: draft.audience,
      channels: channelsEnabled,
      ctaLabel: draft.ctaLabel.trim() || "Découvrir",
      ctaUrl: draft.ctaUrl.trim() || "/menu",
      priority: draft.priority,
      status: "brouillon",
      sentAt: new Date().toISOString(),
      recipientCount,
    };

    setCampaigns((current) => [campaign, ...current]);
    setLastAction("Brouillon sauvegardé avec succès.");
    setSaving(false);
  };

  const sendNotification = () => {
    setSaving(true);
    const campaign: NotificationCampaign = {
      id: Date.now(),
      title: draft.title.trim() || "Notification sans titre",
      message: draft.message.trim() || "Votre message personnalisé",
      type: draft.type,
      audience: draft.audience,
      channels: channelsEnabled,
      ctaLabel: draft.ctaLabel.trim() || "Découvrir",
      ctaUrl: draft.ctaUrl.trim() || "/menu",
      priority: draft.priority,
      status: "envoyee",
      sentAt: new Date().toISOString(),
      recipientCount,
    };

    setCampaigns((current) => [campaign, ...current]);
    setLastAction(`Notification envoyée à ${recipientCount} clients.`);
    setSaving(false);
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
                <select value={draft.type} onChange={(e) => updateDraft("type", e.target.value as NotificationType)}>
                  <option value="promotion">Promotion</option>
                  <option value="nouveaute">Nouvelle offre</option>
                  <option value="personnalise">Personnalisé</option>
                </select>
              </label>

              <label className="notif-field">
                <span>Audience</span>
                <select value={draft.audience} onChange={(e) => updateDraft("audience", e.target.value as NotificationAudience)}>
                  <option value="tous">Tous les clients</option>
                  <option value="fideles">Clients fidèles</option>
                  <option value="nouveaux">Nouveaux clients</option>
                  <option value="inactifs">Clients inactifs</option>
                  <option value="segment">Segment personnalisé</option>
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

            <div className="notif-grid">
              <label className="notif-field">
                <span>Priorité</span>
                <select value={draft.priority} onChange={(e) => updateDraft("priority", e.target.value as NotificationDraft["priority"])}>
                  <option value="faible">Faible</option>
                  <option value="normale">Normale</option>
                  <option value="haute">Haute</option>
                </select>
              </label>

              <div className="notif-field">
                <span>Destinataires estimés</span>
                <div className="notif-metric">{recipientCount} clients</div>
              </div>
            </div>

            <div className="notif-field">
              <span>Canaux</span>
              <div className="notif-checklist">
                <label>
                  <input
                    type="checkbox"
                    checked={draft.channelEmail}
                    onChange={(e) => updateDraft("channelEmail", e.target.checked)}
                  />
                  Email
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.channelPush}
                    onChange={(e) => updateDraft("channelPush", e.target.checked)}
                  />
                  Push mobile
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.channelSms}
                    onChange={(e) => updateDraft("channelSms", e.target.checked)}
                  />
                  SMS
                </label>
              </div>
            </div>

            <div className="notif-grid">
              <label className="notif-field">
                <span>Libellé du bouton</span>
                <input
                  value={draft.ctaLabel}
                  onChange={(e) => updateDraft("ctaLabel", e.target.value)}
                  placeholder="Commander"
                />
              </label>

              <label className="notif-field">
                <span>Lien</span>
                <input
                  value={draft.ctaUrl}
                  onChange={(e) => updateDraft("ctaUrl", e.target.value)}
                  placeholder="/menu"
                />
              </label>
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
              <span className={`notif-tag notif-tag-${draft.type}`}>
                {typeLabel[draft.type]}
              </span>
              <h3>{draft.title || "Titre de votre notification"}</h3>
              <p>{draft.message || "Votre message personnalisé ici..."}</p>

              <div className="notif-cta-row">
                {channelsEnabled.length > 0 ? (
                  channelsEnabled.map((channel) => (
                    <span key={channel} className="notif-pill">
                      {channel}
                    </span>
                  ))
                ) : (
                  <span className="notif-pill muted">Aucun canal sélectionné</span>
                )}
              </div>

              <button className="notif-preview-btn">
                {draft.ctaLabel || "Découvrir"}
              </button>
            </div>

            <div className="notif-summary">
              <div>
                <span>Audience</span>
                <strong>{audienceLabel[draft.audience]}</strong>
              </div>
              <div>
                <span>Canaux</span>
                <strong>{channelsEnabled.length > 0 ? channelsEnabled.join(" • ") : "Aucun"}</strong>
              </div>
            </div>
          </aside>
        </div>

        <section className="notif-panel">
          <div className="notif-history-header">
            <h2>Campagnes récentes</h2>
            <span>{campaigns.length} éléments</span>
          </div>

          <div className="notif-list">
            {campaigns.map((campaign) => (
              <article key={campaign.id} className="notif-item">
                <div className="notif-item-header">
                  <div>
                    <span className={`notif-tag notif-tag-${campaign.type}`}>{typeLabel[campaign.type]}</span>
                    <h3>{campaign.title}</h3>
                  </div>
                  <span className={`notif-status notif-status-${campaign.status}`}>
                    {campaign.status === "envoyee" ? "Envoyée" : "Brouillon"}
                  </span>
                </div>

                <p>{campaign.message}</p>

                <div className="notif-meta">
                  <span>{audienceLabel[campaign.audience]}</span>
                  <span>{campaign.channels.join(" • ") || "Aucun canal"}</span>
                  <span>{campaign.recipientCount} destinataires</span>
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
