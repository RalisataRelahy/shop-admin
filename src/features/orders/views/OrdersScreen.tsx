import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../../supabase/config';
import { IoChevronDown, IoChevronUp, IoRefresh, IoSearch, IoTimeOutline } from 'react-icons/io5';
import { exportOrders } from '../data/ExportData';
import { Button } from '@mui/material';
import { toast } from 'react-toastify';
import OrderPrint, {
  type PrintOrder,
} from './components/OrderPrint';
// ============================================================================
// MODELE DE DONNEES
// ----------------------------------------------------------------------------
// `statut` reflète exactement la contrainte CHECK / ENUM côté base :
//   ARRAY['non_confirmer','reçue','acceptée','en_preparation','prete',
//         'en_cours_de_livraison','livree','annulee']
// Ce tableau ne fait QUE lire, mettre à jour le statut, et supprimer.
// Aucune création de commande ici (les commandes arrivent côté client).
// ============================================================================

export type OrderStatus =
  | 'non_confirmer'
  | 'reçue'
  | 'en_preparation'
  | 'en_cours_de_livraison'
  | 'livree'
  | 'annulee';

// Ligne d'article jointe : chaque ligne référence SOIT product_id (plat, table
// "menu"), SOIT combo_id (table "combo"), jamais les deux. `unit_price` est le
// prix figé au moment de la commande — on l'affiche toujours à la place du
// prix courant du produit, qui a pu changer depuis.
export interface OrderItemRow {
  id: string;
  order_id: string;
  product_id: string | null;
  combo_id: string | null;
  quantity: number;
  unit_price: number;
  menu: { id: string; name: string; image_url: string } | null;
  combo: { id: string; name: string; image_url: string } | null;
  notes?: string | null;
  variante?: { id: string; name: string } | null;
}

export interface Order {
  id: string;
  user_id: string;
  statut: OrderStatus;
  delivery_mode: 'pickup' | 'delivery' | string;
  delivery_address: string;
  notes: string | null;
  payment_method: 'mobile_money' | 'especes' | string;
  total_price: number;
  client_phone: string;
  client_name: string;
  created_at: string;
  order_items: OrderItemRow[];
  pickup_time: string;
  archived_at: string | null;
}

// --- Noms de tables/colonnes réelles — à ajuster si besoin ---
const ORDERS_TABLE = 'orders';
const ORDER_ITEMS_TABLE = 'order_items';

const ORDER_SELECT_QUERY = `
  *,
  ${ORDER_ITEMS_TABLE} (
    id,
    order_id,
    product_id,
    combo_id,
    quantity,
    unit_price,
    notes,
    variante:variant_id(id, name),
    menu:product_id(id, name, image_url),
    combo:combo_id(id, name, image_url)
  )
`;

/** Résout l'affichage d'un article : plat, combo, ou produit supprimé. */
function resolveItemDisplay(item: OrderItemRow): { name: string; imageUrl: string | null } {
  if (item.combo_id && item.combo) {
    return { name: item.combo.name, imageUrl: item.combo.image_url };
  }
  if (item.product_id && item.menu) {
    return { name: item.menu.name, imageUrl: item.menu.image_url };
  }
  return { name: 'Article indisponible', imageUrl: null };
}

// Ordre logique du cycle de vie d'une commande.
const STATUS_ORDER: OrderStatus[] = [
  'non_confirmer',
  'reçue',
  'en_preparation',
  'en_cours_de_livraison',
  'livree',
  'annulee',
];

// Prochaine étape "naturelle" pour l'action rapide en un clic.
// `null` = fin de cycle, pas d'action rapide proposée (utiliser le menu déroulant).
const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  non_confirmer: 'reçue',
  reçue: 'en_preparation',
  en_preparation: 'en_cours_de_livraison',
  en_cours_de_livraison: 'livree',
};

const NEXT_ACTION_LABEL: Partial<Record<OrderStatus, string>> = {
  non_confirmer: 'Confirmer',
  reçue: 'Démarrer la préparation',
  en_preparation: 'Envoyer en livraison',
  en_cours_de_livraison: 'Marquer livrée',
};

// Palette "signal" — chaque statut a une couleur pleine (bandeau), une teinte
// de fond très légère (carte) et une teinte "chip" pour les badges/pastilles.
// Les couleurs sont volontairement saturées et bien distinctes entre elles
// pour rester identifiables d'un coup d'œil, à distance, sans lire le texte.
const STATUS_META: Record<
  OrderStatus,
  { label: string; solid: string; onSolid: string; tint: string; chipBg: string; chipText: string }
> = {
  non_confirmer: {
    label: 'Non confirmée',
    solid: '#E11D2E',
    onSolid: '#FFFFFF',
    tint: '#FDEDEE',
    chipBg: '#FBD5D8',
    chipText: '#8F1420',
  },
  'reçue': {
    label: 'Reçue',
    solid: '#2563EB',
    onSolid: '#FFFFFF',
    tint: '#EAF1FD',
    chipBg: '#D6E4FB',
    chipText: '#1E40AF',
  },
  en_preparation: {
    label: 'En préparation',
    solid: '#D97706',
    onSolid: '#FFFFFF',
    tint: '#FDF3E3',
    chipBg: '#FBE3B8',
    chipText: '#8A5209',
  },
  en_cours_de_livraison: {
    label: 'En livraison',
    solid: '#7C3AED',
    onSolid: '#FFFFFF',
    tint: '#F1EBFC',
    chipBg: '#E0D2FA',
    chipText: '#5B21B6',
  },
  livree: {
    label: 'Livrée',
    solid: '#059669',
    onSolid: '#FFFFFF',
    tint: '#E7F7F1',
    chipBg: '#CBEFDF',
    chipText: '#046C4E',
  },
  annulee: {
    label: 'Annulée',
    solid: '#6B7280',
    onSolid: '#FFFFFF',
    tint: '#F1F1F0',
    chipBg: '#E2E2E0',
    chipText: '#4B4E48',
  },
};

const DELIVERY_MODE_LABEL: Record<string, string> = {
  pickup: 'À récupérer',
  delivery: 'En livraison',
};

const PAYMENT_LABEL: Record<string, string> = {
  mobile_money: 'Mobile Money',
  especes: 'Espèces',
};

// Couleurs "marque" — neutres, indépendantes des couleurs de statut pour ne
// jamais entrer en collision avec elles (ex: le bouton d'action principal
// n'est jamais vert/bleu/etc. pour ne pas se confondre avec un badge de statut).
const COLORS = {
  brand: '#128171',
  brandDark: '#0E6659',
  ink: '#1B1D1B',
  lightGray: '#F1F2F0',
  midGray: '#DEE0DB',
  offWhite: '#FAF8F4',
  textDark: '#20221F',
  textMuted: '#797C74',
  danger: '#C4453C',
  urgent: '#E11D2E',
};

function formatPrice(value: number): string {
  return `${value.toLocaleString('fr-FR')} Ar`;
}

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function minutesSince(iso: string): number {
  const diffMs = Date.now() - new Date(iso).getTime();
  return Math.max(0, Math.round(diffMs / 60000));
}

function matchesSearch(order: Order, query: string): boolean {
  if (!query) return true;

  const q = query.trim().toLowerCase();
  const itemNames = (order.order_items ?? [])
    .map((item) => {
      if (item.combo_id && item.combo) return item.combo.name ?? '';
      if (item.product_id && item.menu) return item.menu.name ?? '';
      return '';
    })
    .join(' ')
    .toLowerCase();

  return (
    order.id.toLowerCase().includes(q) ||
    (order.client_name ?? '').toLowerCase().includes(q) ||
    (order.client_phone ?? '').toLowerCase().includes(q) ||
    (order.notes ?? '').toLowerCase().includes(q) ||
    itemNames.includes(q)
  );
}

// ============================================================================
// COMPOSANT PRINCIPAL
// ============================================================================
interface OrdersDashboardProps {
  view?: 'active' | 'archived';
}

export default function OrdersDashboard({ view = 'active' }: OrdersDashboardProps): React.JSX.Element {
  const isArchiveView = view === 'archived';
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [activeFilter, setActiveFilter] = useState<OrderStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingArchiveId, setPendingArchiveId] = useState<string | null>(null);
  const [pendingPermanentDeleteId, setPendingPermanentDeleteId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);

  // Printer Order==============================
  const [printOrder, setPrintOrder] = useState<{
    order: PrintOrder;
    type: 'commande' | 'livraison';
  } | null>(null);

  const preparePrintOrder = useCallback(
    (
      order: Order,
      type: 'commande' | 'livraison'
    ): void => {

      const printData: PrintOrder = {
        id: order.id,

        clientName: order.client_name,

        clientPhone: order.client_phone,

        deliveryAddress:
          order.delivery_address ?? '',

        deliveryMode:
          DELIVERY_MODE_LABEL[order.delivery_mode]
          ?? order.delivery_mode,

        // Conserver la valeur technique pour la logique du reçu. Le libellé
        // affiché est traduit, il ne doit donc pas servir de condition.
        deliveryModeKey: order.delivery_mode,

        paymentMethod:
          PAYMENT_LABEL[order.payment_method]
          ?? order.payment_method,

        totalPrice: order.total_price,
        pickupTime: order.pickup_time,
        createdAt: order.created_at,

        notes: order.notes,

        items: (order.order_items ?? []).map((item) => {
          const display = resolveItemDisplay(item);

          return {
            id: item.id,

            name: display.name,

            quantity: item.quantity,

            unitPrice: item.unit_price,

            variante: item.variante?.name ?? null,
          };
        }),
      };

      setPrintOrder({
        order: printData,
        type,
      });
    },
    []
  );
  const toggleExpanded = useCallback((orderId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }, []);

  // --- READ : chargement initial (commandes du jour + articles joints) ---
  const fetchTodayOrders = useCallback(async (): Promise<void> => {
    let query = supabase
      .from(ORDERS_TABLE)
      .select(ORDER_SELECT_QUERY)
      .order('created_at', { ascending: false });

    query = isArchiveView
      ? query.not('archived_at', 'is', null)
      : query.is('archived_at', null);

    const { data, error } = await query;

    if (!error && data) {
      setOrders(data as unknown as Order[]);
      setLastSyncedAt(new Date());
      setErrorMessage(null);
    } else if (error) {
      setErrorMessage('Impossible de charger les commandes.');
    }
    setLoading(false);
  }, [isArchiveView]);

  const handleManualRefresh = useCallback(() => {
    setLoading(true);
    fetchTodayOrders();
  }, [fetchTodayOrders]);

  // Le flux temps réel de `orders` ne contient pas les lignes jointes de
  // order_items (Supabase Realtime n'envoie que la table concernée). On
  // recharge donc cette commande précise avec sa jointure à chaque INSERT/UPDATE.
  const fetchOrderWithItems = useCallback(async (orderId: string): Promise<Order | null> => {
    const { data, error } = await supabase
      .from(ORDERS_TABLE)
      .select(ORDER_SELECT_QUERY)
      .eq('id', orderId)
      .single();

    if (error || !data) return null;
    return data as unknown as Order;
  }, []);

  const belongsToCurrentView = useCallback(
    (order: Order): boolean => (isArchiveView ? Boolean(order.archived_at) : !order.archived_at),
    [isArchiveView]
  );

  // --- Chargement initial + abonnement temps réel (INSERT / UPDATE / DELETE) ---
  useEffect(() => {
    fetchTodayOrders();

    const ordersSubscription = supabase
      .channel('table-db-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: ORDERS_TABLE },
        async (payload) => {
          if (payload.eventType === 'INSERT' && payload.new) {
            const fullOrder = await fetchOrderWithItems((payload.new as Order).id);
            if (fullOrder && belongsToCurrentView(fullOrder)) {
              setOrders((prev) => [fullOrder, ...prev]);
              setLastSyncedAt(new Date());
            }
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            const updatedId = (payload.new as Order).id;
            const fullOrder = await fetchOrderWithItems(updatedId);
            if (fullOrder) {
              setOrders((prev) => {
                const withoutUpdated = prev.filter((o) => o.id !== updatedId);
                return belongsToCurrentView(fullOrder) ? [fullOrder, ...withoutUpdated] : withoutUpdated;
              });
              setLastSyncedAt(new Date());
            }
          } else if (payload.eventType === 'DELETE' && payload.old) {
            const deletedId = (payload.old as Partial<Order>).id;
            if (deletedId) {
              setOrders((prev) => prev.filter((o) => o.id !== deletedId));
              setLastSyncedAt(new Date());
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(ordersSubscription);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchTodayOrders, fetchOrderWithItems, belongsToCurrentView]);

  // --- UPDATE : changement de statut, avec mise à jour optimiste ---
  const handleUpdateStatus = useCallback(async (orderId: string, newStatus: OrderStatus): Promise<void> => {
    let previousStatus: OrderStatus | null = null;
    setOrders((prev) =>
      prev.map((o) => {
        if (o.id === orderId) {
          previousStatus = o.statut;
          return { ...o, statut: newStatus };
        }
        return o;
      })
    );

    setUpdatingId(orderId);
    const { error } = await supabase
      .from(ORDERS_TABLE)
      .update({ statut: newStatus, updated_at: new Date().toISOString() })
      .eq('id', orderId);
    setUpdatingId(null);

    if (error) {
      setErrorMessage(`Échec de la mise à jour : ${error.message}`);
      // Rollback en cas d'échec réseau/serveur.
      if (previousStatus) {
        setOrders((prev) =>
          prev.map((o) => (o.id === orderId ? { ...o, statut: previousStatus as OrderStatus } : o))
        );
      }
    }
  }, []);

  // --- DELETE : suppression confirmée (optimiste, restaurée en cas d'échec) ---
  const confirmArchive = useCallback(async (): Promise<void> => {
    if (!pendingArchiveId) return;
    const idToArchive = pendingArchiveId;
    setPendingArchiveId(null);

    const archivedOrder = orders.find((o) => o.id === idToArchive) ?? null;
    setOrders((prev) => prev.filter((o) => o.id !== idToArchive));

    const { error } = await supabase
      .from(ORDERS_TABLE)
      .update({ archived_at: new Date().toISOString() })
      .eq('id', idToArchive);
    if (error) {
      setErrorMessage(`Échec de la suppression : ${error.message}`);
      if (archivedOrder) {
        setOrders((prev) => [archivedOrder, ...prev].sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        ));
      }
      return;
    }
    toast.success('Commande archivée.');
  }, [pendingArchiveId, orders]);

  const restoreOrder = useCallback(async (orderId: string): Promise<void> => {
    const restoredOrder = orders.find((o) => o.id === orderId) ?? null;
    setOrders((prev) => prev.filter((o) => o.id !== orderId));

    const { error } = await supabase
      .from(ORDERS_TABLE)
      .update({ archived_at: null })
      .eq('id', orderId);

    if (error) {
      setErrorMessage(`Impossible de restaurer la commande : ${error.message}`);
      toast.error(`Impossible de restaurer la commande : ${error.message}`);
      if (restoredOrder) setOrders((prev) => [restoredOrder, ...prev]);
      return;
    }
    toast.success('Commande restaurée.');
  }, [orders]);

  const confirmPermanentDelete = useCallback(async (): Promise<void> => {
    if (!pendingPermanentDeleteId) return;
    const idToDelete = pendingPermanentDeleteId;
    setPendingPermanentDeleteId(null);
    const deletedOrder = orders.find((o) => o.id === idToDelete) ?? null;
    setOrders((prev) => prev.filter((o) => o.id !== idToDelete));

    const { error } = await supabase.from(ORDERS_TABLE).delete().eq('id', idToDelete);
    if (error) {
      setErrorMessage(`Impossible de supprimer la commande : ${error.message}`);
      if (deletedOrder) setOrders((prev) => [deletedOrder, ...prev]);
      return;
    }
    toast.success('Commande supprimée définitivement.');
  }, [pendingPermanentDeleteId, orders]);

  const counts = useMemo(() => {
    const base: Record<string, number> = { all: orders.length };
    for (const s of STATUS_ORDER) base[s] = 0;
    for (const o of orders) base[o.statut] = (base[o.statut] ?? 0) + 1;
    return base;
  }, [orders]);

  const filteredOrders = useMemo(() => {
    return orders
      .filter((o) => (activeFilter === 'all' ? true : o.statut === activeFilter))
      .filter((o) => matchesSearch(o, searchQuery));
  }, [orders, activeFilter, searchQuery]);

  useEffect(() => {
    if (!printOrder) return;

    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPrintOrder(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [printOrder]);

  const todayRevenue = useMemo(
    () =>
      orders
        .filter((o) => o.statut !== 'annulee')
        .reduce((sum, o) => sum + (o.total_price ?? 0), 0),
    [orders]
  );

  return (
    <div style={styles.page} className="orders-page">
      <style>{`
        @keyframes pulse {
          0% { box-shadow: 0 0 0 0 rgba(18,129,113,0.4); }
          70% { box-shadow: 0 0 0 8px rgba(18,129,113,0); }
          100% { box-shadow: 0 0 0 0 rgba(18,129,113,0); }
        }
        @keyframes pulseUrgent {
          0% { box-shadow: 0 0 0 0 rgba(225,29,46,0.45); }
          70% { box-shadow: 0 0 0 9px rgba(225,29,46,0); }
          100% { box-shadow: 0 0 0 0 rgba(225,29,46,0); }
        }
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(6px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @media (prefers-reduced-motion: reduce) {
          .order-card, .items-panel { animation: none !important; }
          .live-dot, .urgent-dot { animation: none !important; }
        }
        .order-card {height: 200px; animation: fadeIn 0.22s ease-out; transition: box-shadow 0.18s ease, transform 0.18s ease; margin-bottom:10px}
        .order-card:hover { box-shadow: 0 8px 22px rgba(27,29,27,0.10); transform: translateY(-2px); }
        .filter-pill { transition: background-color 0.15s ease, color 0.15s ease, transform 0.1s ease; }
        .filter-pill:active { transform: scale(0.97); }
        .icon-btn { transition: background-color 0.15s ease, transform 0.1s ease; }
        .icon-btn:active { transform: scale(0.96); }
        .primary-action { transition: filter 0.15s ease, transform 0.1s ease; }
        .primary-action:hover { filter: brightness(1.15); }
        .primary-action:active { transform: scale(0.97); }
        select.status-select { transition: border-color 0.15s ease; }
        select.status-select:hover { border-color: ${COLORS.brand}; }
        .search-input:focus, select.status-select:focus, button:focus-visible {
          outline: 2px solid ${COLORS.brand};
          outline-offset: 2px;
        }
        .live-dot { animation: pulse 2s infinite; }
        .urgent-dot { animation: pulseUrgent 1.3s infinite; background-color: #FFFFFF !important; }

        /* Liste ligne par ligne : une commande = une bande horizontale.
           La couleur de statut se lit en bordure gauche, sur toute la
           hauteur de la ligne, visible même en défilement rapide. */
        .orders-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .orders-row-scan {
          display: flex;
          align-items: center;
          gap: clamp(10px, 2vw, 10px);
          flex-wrap: wrap;
          cursor: pointer;
        }
        .orders-row-actions {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }

        /* Ultra-responsive breakpoints */
        @media (max-width: 1200px) {
          .orders-page { padding: 20px 16px 40px; }
          .orders-header { gap: 8px; }
          .orders-title { font-size: 22px; }
          .orders-col-meta { display: none; }
        }

        @media (max-width: 900px) {
          .orders-col-delivery { display: none; }
        }

        @media (max-width: 768px) {
          .orders-page { padding: 16px 12px 36px; max-width: 100%; }
          .orders-header { flex-direction: column; align-items: flex-start; gap: 12px; }
          .orders-header-actions { width: 100%; flex-direction: column; gap: 8px; }
          .orders-header-badge { width: 100%; }
          .orders-title { font-size: 20px; }
          .orders-toolbar { gap: 10px; }
          .orders-search-wrap { max-width: 100%; width: 100%; }
          .orders-filter-bar { gap: 6px; }
          .filter-pill { padding: 6px 10px; font-size: 12px; }
          .orders-row { padding: 10px 12px; }
          .orders-row-scan { gap: 8px 12px; }
          .orders-client-name { font-size: 13.5px; max-width: 40vw; }
          .orders-col-wait { display: none; }
          .orders-total-value { font-size: 15px; }
          .orders-primary-btn { padding: 9px 12px; font-size: 12px; flex: 1 1 auto; }
          .orders-select { padding: 8px 10px; font-size: 12px; }
          .orders-notes { font-size: 12px; margin-top: 6px; }
          .orders-expand-toggle { font-size: 12px; }
          .orders-item-row { gap: 10px; }
          .orders-item-thumb { width: 36px; height: 36px; }
          .orders-item-name { font-size: 12px; }
          .orders-item-qty { font-size: 11px; }
          .orders-item-total { font-size: 12px; }
          .orders-print-btn { padding: 7px 10px; font-size: 11.5px; }
          .orders-delete-btn { padding: 7px 8px; font-size: 11.5px; }
          .orders-empty-state { padding: 40px 15px; }
          .orders-empty-title { font-size: 14px; }
          .orders-empty-text { font-size: 12px; }
        }

        @media (max-width: 560px) {
          .orders-col-payment { display: none; }
          .orders-col-items { display: none; }
        }

        @media (max-width: 480px) {
          .orders-page { padding: 12px 8px 28px; }
          .orders-header { gap: 10px; }
          .orders-title { font-size: 18px; margin-bottom: 4px; }
          .orders-live-row { font-size: 11px; gap: 4px; }
          .orders-toolbar { gap: 8px; margin-bottom: 6px; }
          .orders-search-wrap { padding: 7px 10px; }
          .orders-search-input { font-size: 12px; }
          .orders-filter-bar { gap: 4px; overflow-x: auto; padding-bottom: 4px; -webkit-overflow-scrolling: touch; }
          .filter-pill { padding: 5px 9px; font-size: 11px; flex-shrink: 0; }
          .orders-list { gap: 8px; }
          .orders-row { border-radius: 10px; padding: 10px; }
          .orders-row-scan { gap: 6px 10px; }
          .orders-client-name { font-size: 13px; max-width: 34vw; }
          .orders-status-chip { font-size: 10px; padding: 3px 8px; }
          .orders-order-id { display: none; }
          .orders-row-actions { width: 100%; }
          .orders-primary-btn { width: 100%; padding: 10px 12px; font-size: 12.5px; order: -1; }
          .orders-select { width: 100%; padding: 9px 10px; font-size: 12px; }
          .orders-print-row { width: 100%; }
          .orders-print-btn { flex: 1 1 auto; padding: 9px 10px; font-size: 11.5px; }
          .orders-delete-btn { padding: 9px 10px; font-size: 11.5px; }
          .orders-items-panel { margin-top: 8px; padding-top: 10px; gap: 8px; }
          .orders-item-thumb { width: 32px; height: 32px; }
          .orders-item-info { flex: 1; }
          .orders-item-name { font-size: 11px; }
          .orders-item-qty { font-size: 10px; }
          .orders-item-total { font-size: 11px; }
          .orders-expand-toggle { font-size: 11px; gap: 3px; }
          .orders-empty-state { padding: 30px 12px; border-radius: 12px; }
          .orders-empty-title { font-size: 13px; margin-bottom: 5px; }
          .orders-empty-text { font-size: 11px; }
          .orders-dialog { padding: 18px; max-width: 90vw; }
          .orders-dialog-text { font-size: 13px; margin-bottom: 16px; }
        }

        @media (max-width: 360px) {
          .orders-page { padding: 10px 6px 24px; }
          .orders-title { font-size: 16px; }
          .filter-pill { padding: 4px 8px; font-size: 10px; }
          .orders-primary-btn { padding: 8px 10px; font-size: 12px; }
        }
      `}</style>

      <header style={styles.header} className="orders-header">
        <div>
          <h1 style={styles.title} className="orders-title">{isArchiveView ? 'Archives' : 'Commandes'}</h1>
          <div style={styles.liveRow} className="orders-live-row">
            <span className="live-dot" style={styles.liveDot} />
            <span style={styles.liveText} className="orders-live-text">
              {lastSyncedAt
                ? `Synchronisé à ${formatDate(lastSyncedAt.toISOString())}`
                : 'Synchronisation en direct'}
            </span>
            <button
              className="icon-btn"
              onClick={handleManualRefresh}
              style={styles.refreshBtn}
              aria-label="Actualiser les commandes"
              title="Actualiser"
            >
              <IoRefresh size={14} />
            </button>
          </div>
        </div>

        <div style={styles.headerActions} className="orders-header-actions">
          {!isArchiveView && <Button onClick={exportOrders} variant="outlined" size="small">
            Exporter les commandes
          </Button>}

          <div style={styles.totalBadge} className="orders-header-badge">
            <span style={styles.totalNumber}>{orders.length}</span>
            <span style={styles.totalLabel}>{isArchiveView ? 'archivée' : 'commande'}{orders.length > 1 ? 's' : ''}</span>
          </div>

          {!isArchiveView && <div style={{ ...styles.totalBadge, borderColor: COLORS.brand, backgroundColor: '#EFF8F6' }} className="orders-header-badge">
            <span style={{ ...styles.totalNumber, color: COLORS.brandDark }}>{formatPrice(todayRevenue)}</span>
            <span style={styles.totalLabel}>encaissé aujourd'hui</span>
          </div>}
        </div>
      </header>

      {errorMessage && (
        <div style={styles.errorBanner} role="alert">
          <span>{errorMessage}</span>
          <button style={styles.errorDismiss} onClick={() => setErrorMessage(null)}>
            Fermer
          </button>
        </div>
      )}

      <div style={styles.toolbar} className="orders-toolbar">
        <div style={styles.searchWrap} className="orders-search-wrap">
          <IoSearch size={15} color={COLORS.textMuted} />
          <input
            className="search-input orders-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Rechercher par nom, téléphone ou n° de commande"
            style={styles.searchInput}
            aria-label="Rechercher une commande"
          />
        </div>

        <div style={styles.filterBar} className="orders-filter-bar">
          <FilterPill
            label="Toutes"
            count={counts.all}
            active={activeFilter === 'all'}
            onClick={() => setActiveFilter('all')}
          />
          {STATUS_ORDER.map((s) => (
            <FilterPill
              key={s}
              label={STATUS_META[s].label}
              count={counts[s] ?? 0}
              active={activeFilter === s}
              color={STATUS_META[s].solid}
              onClick={() => setActiveFilter(s)}
            />
          ))}
        </div>
      </div>

      {loading ? (
        <div style={styles.list} className="orders-list">
          {[0, 1, 2].map((i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      ) : filteredOrders.length === 0 ? (
        <div style={styles.emptyState} className="orders-empty-state">
          <p style={styles.emptyTitle} className="orders-empty-title">{isArchiveView ? 'Aucune archive' : 'Aucune commande'}</p>
          <p style={styles.emptyText} className="orders-empty-text">
            {searchQuery
              ? 'Aucune commande ne correspond à votre recherche.'
              : activeFilter === 'all'
                ? isArchiveView
                  ? 'Les commandes archivées apparaîtront ici.'
                  : 'Les nouvelles commandes apparaîtront ici automatiquement.'
                : 'Aucune commande ne correspond à ce statut pour le moment.'}
          </p>
        </div>
      ) : (
        <div style={styles.list} className="orders-list">
          {filteredOrders.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              isUpdating={updatingId === order.id}
              expanded={expandedIds.has(order.id)}
              isArchiveView={isArchiveView}
              onToggleExpanded={toggleExpanded}
              onStatusChange={handleUpdateStatus}
              onArchiveRequest={setPendingArchiveId}
              onRestore={restoreOrder}
              onPermanentDeleteRequest={setPendingPermanentDeleteId}
              onPrint={(order, type) =>
                preparePrintOrder(order, type)
              }
            />
          ))}
        </div>
      )}

      {printOrder && createPortal(
        <div
          className="orders-print-modal"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(32, 32, 32, 0.35)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            padding: '28px 16px',
            overflowY: 'auto',
            zIndex: 100,
          }}
          onClick={() => setPrintOrder(null)}
        >
          <div onClick={(event) => event.stopPropagation()}>
            <OrderPrint
              order={printOrder.order}
              type={printOrder.type}
              onClose={() => setPrintOrder(null)}
            />
          </div>
        </div>,
        document.body,
      )}

      {pendingArchiveId && (
        <ConfirmDialog
          message="Archiver cette commande ? Elle ne sera pas supprimée et restera disponible dans les archives."
          onCancel={() => setPendingArchiveId(null)}
          onConfirm={confirmArchive}
          confirmLabel="Archiver"
        />
      )}

      {pendingPermanentDeleteId && (
        <ConfirmDialog
          message="Supprimer définitivement cette commande ? Cette action est irréversible."
          onCancel={() => setPendingPermanentDeleteId(null)}
          onConfirm={confirmPermanentDelete}
          confirmLabel="Supprimer définitivement"
        />
      )}

    </div>
  );
}

// ============================================================================
// SOUS-COMPOSANTS
// ============================================================================

const FilterPill = React.memo(function FilterPill({
  label,
  count,
  active,
  color,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  color?: string;
  onClick: () => void;
}) {
  return (
    <button
      className="filter-pill"
      onClick={onClick}
      style={{
        ...styles.pill,
        backgroundColor: active ? (color ?? COLORS.ink) : COLORS.lightGray,
        color: active ? '#FFFFFF' : COLORS.textMuted,
      }}
    >
      {label}
      <span
        style={{
          ...styles.pillCount,
          backgroundColor: active ? 'rgba(255,255,255,0.25)' : 'rgba(32,34,31,0.08)',
          color: active ? '#FFFFFF' : COLORS.textMuted,
        }}
      >
        {count}
      </span>
    </button>
  );
});

const OrderCard = React.memo(function OrderCard({
  order,
  isUpdating,
  expanded,
  isArchiveView,
  onToggleExpanded,
  onStatusChange,
  onArchiveRequest,
  onRestore,
  onPermanentDeleteRequest,
  onPrint,
}: {
  order: Order;
  isUpdating: boolean;
  expanded: boolean;
  isArchiveView: boolean;
  onToggleExpanded: (orderId: string) => void;
  onStatusChange: (orderId: string, status: OrderStatus) => void;
  onPrint: (order: Order, type: 'commande' | 'livraison') => void;
  onArchiveRequest: (orderId: string) => void;
  onRestore: (orderId: string) => void;
  onPermanentDeleteRequest: (orderId: string) => void;
}) {
  const meta = STATUS_META[order.statut] ?? STATUS_META.non_confirmer;
  const items = order.order_items ?? [];
  const itemCount = items.reduce((sum, it) => sum + it.quantity, 0);
  const isUrgent = order.statut === 'non_confirmer';
  const nextStatus = NEXT_STATUS[order.statut];
  const nextLabel = NEXT_ACTION_LABEL[order.statut];
  const waitMinutes = minutesSince(order.created_at);
  const deliveryLabel = order.delivery_mode === 'delivery'
    ? `${DELIVERY_MODE_LABEL[order.delivery_mode]} · ${order.delivery_address}`
    : DELIVERY_MODE_LABEL[order.delivery_mode] ?? order.delivery_mode;

  return (
    <div
      className="order-card orders-row"
      style={{
        ...styles.row,
        backgroundColor: meta.tint,
        borderLeft: `10px solid ${meta.solid}`,
        boxShadow: isUrgent ? `0 0 0 2px ${meta.solid}` : `0 0 0 1px ${COLORS.midGray}`,
      }}
    >
      {/* Ligne de lecture rapide : statut, client, montant — tout ce qu'il
          faut voir d'un coup d'œil, même de loin. Cliquer déplie les articles. */}
      <div
        className="orders-row-scan"
        onClick={() => (items.length > 0 ? onToggleExpanded(order.id) : undefined)}
        role={items.length > 0 ? 'button' : undefined}
      >
        <span
          className="orders-status-chip"
          style={{ ...styles.statusChip, backgroundColor: meta.solid, color: meta.onSolid }}
        >
          {isUrgent && <span className="urgent-dot" style={styles.urgentDot} />}
          {meta.label}
        </span>

        <span style={styles.orderId} className="orders-order-id orders-col-meta">
          #{order.id.slice(0, 6)} · {formatDate(order.created_at)}
        </span>

        <span style={styles.clientName} className="orders-client-name">{order.client_name}</span>
        <span style={styles.clientPhone} className="orders-col-meta">{order.client_phone}</span>

        <span style={styles.metaChipNeutral} className="orders-col-delivery">{deliveryLabel}</span>
        <span style={styles.metaChipNeutral} className="orders-col-payment">
          {PAYMENT_LABEL[order.payment_method] ?? order.payment_method}
        </span>
        <span style={styles.metaChipNeutral} className="orders-col-items">
          {itemCount} art.
        </span>

        {!isArchiveView && (
          <span
            className="orders-col-wait"
            style={{ ...styles.waitBadge, color: isUrgent ? COLORS.urgent : COLORS.textMuted }}
          >
            <IoTimeOutline size={12} /> {waitMinutes} min
          </span>
        )}
        {isArchiveView && order.archived_at && (
          <span style={styles.metaChipNeutral} className="orders-col-meta">Archivée le {formatDate(order.archived_at)}</span>
        )}

        <span style={styles.totalValue} className="orders-total-value">{formatPrice(order.total_price)}</span>

        {items.length > 0 && (
          <button
            style={styles.expandToggle}
            className="orders-expand-toggle"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpanded(order.id);
            }}
            aria-label={expanded ? 'Masquer les articles' : 'Voir les articles'}
          >
            Voir les commandes{expanded ? <IoChevronUp size={16} /> : <IoChevronDown size={16} />}
          </button>
        )}
      </div>

      {order.notes && <p style={styles.notes} className="orders-notes">{order.notes}</p>}

      {expanded && items.length > 0 && (
        <div className="items-panel orders-items-panel" style={styles.itemsPanel}>
          {items.map((item) => {
            const { name, imageUrl } = resolveItemDisplay(item);
            const lineTotal = item.quantity * item.unit_price;
            return (
              <div key={item.id} style={styles.itemRow} className="orders-item-row">
                {imageUrl ? (
                  <img src={imageUrl} alt={name} style={styles.itemThumb} className="orders-item-thumb" loading="lazy" />
                ) : (
                  <div style={styles.itemThumbFallback} className="orders-item-thumb" />
                )}
                <div style={styles.itemInfo} className="orders-item-info">
                  <span style={styles.itemName} className="orders-item-name">{name}</span>
                  {item.variante?.name && (
                    <span style={{ ...styles.itemQty, marginTop: 2 }} className="orders-item-qty">Taille : {item.variante.name}</span>
                  )}
                  <span style={styles.itemQty} className="orders-item-qty">
                    {item.quantity} × {formatPrice(item.unit_price)}
                  </span>
                </div>
                <span style={styles.itemTotal} className="orders-item-total">{formatPrice(lineTotal)}</span>
              </div>
            );
          })}
        </div>
      )}

      <div style={styles.rowActions} className="orders-row-actions" onClick={(e) => e.stopPropagation()}>
        {!isArchiveView && nextStatus && nextLabel && (
          <button
            className="primary-action orders-primary-btn"
            disabled={isUpdating}
            onClick={() => onStatusChange(order.id, nextStatus)}
            style={{
              ...styles.primaryActionBtn,
              backgroundColor: isUpdating ? COLORS.midGray : COLORS.ink,
              cursor: isUpdating ? 'default' : 'pointer',
            }}
          >
            {isUpdating ? 'Mise à jour…' : nextLabel}
          </button>
        )}

        {!isArchiveView && <select
          className="status-select orders-select"
          value={order.statut}
          disabled={isUpdating}
          onChange={(e) => onStatusChange(order.id, e.target.value as OrderStatus)}
          style={styles.select}
          aria-label="Changer le statut manuellement"
        >
          {STATUS_ORDER.map((s) => (
            <option key={s} value={s}>
              {STATUS_META[s].label}
            </option>
          ))}
        </select>}

        {order.statut !== 'non_confirmer' && (
          <div style={styles.printRow} className="orders-print-row">
            <button
              type="button"
              onClick={() => onPrint(order, 'commande')}
              className="orders-print-btn"
              style={styles.printOrderBtn}
            >
              Bon de commande
            </button>

            <button
              type="button"
              onClick={() => onPrint(order, 'livraison')}
              className="orders-print-btn"
              style={styles.printDeliveryBtn}
            >
              Ticket de cuisine
            </button>
          </div>
        )}

        {isArchiveView ? (
          <button
            className="icon-btn orders-delete-btn"
            onClick={() => onRestore(order.id)}
            style={{ ...styles.deleteBtn, color: COLORS.brandDark }}
            aria-label="Restaurer la commande"
          >
            Restaurer
          </button>
        ) : (
          <button
            className="icon-btn orders-delete-btn"
            onClick={() => onArchiveRequest(order.id)}
            style={styles.deleteBtn}
            aria-label="Archiver la commande"
          >
            Archiver
          </button>
        )}
        <button
          className="icon-btn orders-delete-btn"
          onClick={() => onPermanentDeleteRequest(order.id)}
          style={styles.deleteBtn}
          aria-label="Supprimer définitivement la commande"
        >
          Supprimer définitivement
        </button>
      </div>
    </div>
  );
});

function SkeletonCard() {
  return (
    <div style={styles.skeletonCard}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <div style={{ ...styles.skeletonBlock, width: 110, height: 24, borderRadius: 20 }} />
        <div style={{ ...styles.skeletonBlock, width: '25%', height: 14 }} />
        <div style={{ ...styles.skeletonBlock, width: '15%', height: 14, marginLeft: 'auto' }} />
      </div>
    </div>
  );
}

function ConfirmDialog({
  message,
  onCancel,
  onConfirm,
  confirmLabel = 'Supprimer',
}: {
  message: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel?: string;
}) {
  return (
    <div style={styles.overlay} className="orders-overlay" onClick={onCancel}>
      <div style={styles.dialog} className="orders-dialog" onClick={(e) => e.stopPropagation()} role="alertdialog" aria-modal="true">
        <p style={styles.dialogText} className="orders-dialog-text">{message}</p>
        <div style={styles.dialogActions} className="orders-dialog-actions">
          <button style={styles.dialogCancel} className="orders-dialog-cancel" onClick={onCancel}>
            Annuler
          </button>
          <button style={styles.dialogConfirm} className="orders-dialog-confirm" onClick={onConfirm} autoFocus>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// STYLES
// ============================================================================
const styles: Record<string, React.CSSProperties> = {
  page: {
    padding: 'clamp(12px, 3vw, 28px) clamp(8px, 4vw, 24px) clamp(28px, 5vw, 60px)',
    backgroundColor: COLORS.offWhite,
    minHeight: '100vh',
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    maxWidth: '100%',
    margin: '0 auto',
    width: '100%',
    boxSizing: 'border-box',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 'clamp(12px, 3vw, 20px)',
    flexWrap: 'wrap',
    gap: 'clamp(8px, 2vw, 12px)',
    width: '100%',
  },
  title: {
    color: COLORS.textDark,
    fontSize: 'clamp(18px, 5vw, 26px)',
    fontWeight: 700,
    letterSpacing: '-0.4px',
    margin: 0,
  },
  liveRow: { display: 'flex', alignItems: 'center', gap: 'clamp(4px, 1vw, 8px)', marginTop: 'clamp(3px, 1vw, 6px)' },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: '50%',
    backgroundColor: COLORS.brand,
    flexShrink: 0,
  },
  liveText: { fontSize: 'clamp(11px, 2vw, 13px)', color: COLORS.textMuted },
  refreshBtn: {
    border: 'none',
    background: 'none',
    color: COLORS.textMuted,
    cursor: 'pointer',
    padding: 2,
    display: 'flex',
    alignItems: 'center',
    borderRadius: 6,
  },
  headerActions: { display: 'flex', alignItems: 'center', gap: 'clamp(8px, 2vw, 10px)', flexWrap: 'wrap', width: 'auto' },
  totalBadge: {
    display: 'flex',
    alignItems: 'baseline',
    gap: 'clamp(4px, 1vw, 6px)',
    backgroundColor: '#FFFFFF',
    border: `1px solid ${COLORS.midGray}`,
    borderRadius: 12,
    padding: 'clamp(8px, 2vw, 10px) clamp(12px, 3vw, 16px)',
    minWidth: 'auto',
    flexShrink: 0,
  },
  totalNumber: { fontSize: 'clamp(14px, 3vw, 18px)', fontWeight: 700, color: COLORS.textDark, whiteSpace: 'nowrap' },
  totalLabel: { fontSize: 'clamp(10px, 2vw, 12.5px)', color: COLORS.textMuted, whiteSpace: 'nowrap' },
  errorBanner: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FBEAE8',
    color: COLORS.danger,
    padding: 'clamp(8px, 2vw, 10px) clamp(12px, 3vw, 16px)',
    borderRadius: 10,
    fontSize: 'clamp(12px, 2vw, 14px)',
    marginBottom: 16,
    gap: 12,
    flexWrap: 'wrap',
  },
  errorDismiss: {
    background: 'none',
    border: 'none',
    color: COLORS.danger,
    fontWeight: 600,
    cursor: 'pointer',
    fontSize: 'clamp(11px, 2vw, 13px)',
  },
  toolbar: {
    position: 'sticky',
    top: 0,
    zIndex: 5,
    backgroundColor: COLORS.offWhite,
    paddingBottom: 'clamp(10px, 2vw, 14px)',
    marginBottom: 'clamp(6px, 1vw, 8px)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'clamp(8px, 2vw, 12px)',
    width: '100%',
  },
  searchWrap: {
    display: 'flex',
    alignItems: 'center',
    gap: 'clamp(6px, 1vw, 8px)',
    backgroundColor: '#FFFFFF',
    border: `1px solid ${COLORS.midGray}`,
    borderRadius: 10,
    padding: 'clamp(7px, 1vw, 9px) clamp(10px, 2vw, 14px)',
    width: '100%',
    maxWidth: 'clamp(280px, 90vw, 420px)',
    boxSizing: 'border-box',
  },
  searchInput: {
    border: 'none',
    outline: 'none',
    fontSize: 'clamp(12px, 2vw, 13.5px)',
    color: COLORS.textDark,
    width: '100%',
    backgroundColor: 'transparent',
  },
  filterBar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'clamp(6px, 1.5vw, 8px)',
    width: '100%',
  },
  pill: {
    display: 'flex',
    alignItems: 'center',
    gap: 'clamp(4px, 1vw, 6px)',
    border: 'none',
    borderRadius: 30,
    padding: 'clamp(5px, 1vw, 7px) clamp(10px, 2vw, 12px)',
    fontSize: 'clamp(11px, 2vw, 13px)',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  pillCount: {
    borderRadius: 20,
    fontSize: 'clamp(10px, 1.5vw, 11px)',
    fontWeight: 700,
    padding: '1px clamp(5px, 1vw, 7px)',
  },
  list: { width: '100%' },
  row: {
    backgroundColor: '#FFFFFF',
    borderRadius: 'clamp(10px, 1.5vw, 12px)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'clamp(6px, 1vw, 8px)',
    width: '100%',
    boxSizing: 'border-box',
    padding: 'clamp(10px, 1.5vw, 12px) clamp(14px, 2vw, 18px)',
  },
  statusChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 'clamp(11px, 1.6vw, 12.5px)',
    fontWeight: 800,
    padding: '5px 11px',
    borderRadius: 20,
    whiteSpace: 'nowrap',
    letterSpacing: '0.2px',
    flexShrink: 0,
  },
  urgentDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    display: 'inline-block',
  },
  orderId: {
    fontFamily: "'SFMono-Regular', Consolas, Menlo, monospace",
    fontSize: 'clamp(10px, 1.5vw, 11.5px)',
    fontWeight: 600,
    color: COLORS.textMuted,
    letterSpacing: '0.2px',
    flexShrink: 0,
  },
  clientName: {
    fontSize: 'clamp(14px, 2vw, 16px)',
    fontWeight: 800,
    color: COLORS.textDark,
    lineHeight: 1.2,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flex: '1 1 140px',
    minWidth: 0,
  },
  clientPhone: {
    fontSize: 'clamp(11px, 1.6vw, 12.5px)',
    color: COLORS.textMuted,
    flexShrink: 0,
  },
  totalValue: {
    fontSize: 'clamp(15px, 2.2vw, 18px)',
    fontWeight: 800,
    color: COLORS.brandDark,
    whiteSpace: 'nowrap',
    marginLeft: 'auto',
    flexShrink: 0,
  },
  waitBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    fontSize: 'clamp(10px, 1.5vw, 11.5px)',
    fontWeight: 700,
    flexShrink: 0,
  },
  metaChipNeutral: {
    fontSize: 'clamp(10px, 1.5vw, 11.5px)',
    fontWeight: 600,
    padding: '3px 9px',
    borderRadius: 20,
    backgroundColor: COLORS.lightGray,
    color: COLORS.textMuted,
    whiteSpace: 'nowrap',
    flexShrink: 0,
    maxWidth: 220,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  notes: {
    margin: 0,
    fontSize: 'clamp(11px, 2vw, 13px)',
    color: COLORS.textMuted,
    fontStyle: 'italic',
  },
  rowActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 'clamp(6px, 1.5vw, 8px)',
    flexWrap: 'wrap',
    width: '100%',
    paddingTop: 4,
    borderTop: `1px solid rgba(32,34,31,0.06)`,
    marginTop: 2,
  },
  primaryActionBtn: {
    border: 'none',
    color: '#FFFFFF',
    fontSize: 'clamp(11.5px, 2vw, 13px)',
    fontWeight: 700,
    padding: 'clamp(9px, 1.5vw, 10px) clamp(14px, 2vw, 16px)',
    borderRadius: 10,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    flex: '1 1 auto',
  },
  expandToggle: {
    border: 'none',
    background: COLORS.lightGray,
    color: COLORS.brandDark,
    padding: 6,
    borderRadius: 8,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  itemsPanel: {
    paddingTop: 'clamp(8px, 1.5vw, 10px)',
    borderTop: `1px solid ${COLORS.midGray}`,
    display: 'flex',
    flexDirection: 'column',
    gap: 'clamp(8px, 1.5vw, 10px)',
    animation: 'fadeIn 0.2s ease-out',
    width: '100%',
  },
  itemRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 'clamp(10px, 2vw, 12px)',
    width: '100%',
  },
  itemThumb: {
    width: 'clamp(32px, 8vw, 40px)',
    height: 'clamp(32px, 8vw, 40px)',
    borderRadius: 8,
    objectFit: 'cover',
    backgroundColor: COLORS.lightGray,
    flexShrink: 0,
  },
  itemThumbFallback: {
    width: 'clamp(32px, 8vw, 40px)',
    height: 'clamp(32px, 8vw, 40px)',
    borderRadius: 8,
    backgroundColor: COLORS.lightGray,
    flexShrink: 0,
  },
  itemInfo: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 },
  itemName: {
    fontSize: 'clamp(11px, 2vw, 13.5px)',
    fontWeight: 600,
    color: COLORS.textDark,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  itemQty: { fontSize: 'clamp(10px, 1.5vw, 12.5px)', color: COLORS.textMuted, marginTop: 2 },
  itemTotal: { fontSize: 'clamp(11px, 2vw, 13.5px)', fontWeight: 700, color: COLORS.textDark, flexShrink: 0 },
  select: {
    border: `1px solid ${COLORS.midGray}`,
    borderRadius: 10,
    padding: 'clamp(8px, 1.5vw, 9px) clamp(10px, 2vw, 12px)',
    fontSize: 'clamp(11px, 2vw, 13px)',
    fontWeight: 600,
    color: COLORS.textDark,
    backgroundColor: COLORS.lightGray,
    cursor: 'pointer',
    outline: 'none',
  },
  printRow: { display: 'flex', gap: 'clamp(6px, 1.5vw, 8px)', flexWrap: 'wrap', flex: '1 1 auto' },
  deleteBtn: {
    border: 'none',
    backgroundColor: 'transparent',
    color: COLORS.danger,
    fontSize: 'clamp(11px, 2vw, 13px)',
    fontWeight: 600,
    padding: 'clamp(8px, 1.5vw, 9px) clamp(8px, 2vw, 10px)',
    borderRadius: 10,
    cursor: 'pointer',
  },
  emptyState: {
    textAlign: 'center',
    padding: 'clamp(30px, 8vw, 60px) clamp(15px, 5vw, 20px)',
    backgroundColor: '#FFFFFF',
    borderRadius: 'clamp(12px, 2vw, 14px)',
    border: `1px dashed ${COLORS.midGray}`,
    width: '100%',
    boxSizing: 'border-box',
  },
  emptyTitle: { fontSize: 'clamp(13px, 3vw, 16px)', fontWeight: 700, color: COLORS.textDark, marginBottom: 6 },
  emptyText: { fontSize: 'clamp(11px, 2vw, 14px)', color: COLORS.textMuted, margin: 0 },
  skeletonCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 'clamp(10px, 1.5vw, 12px)',
    border: `1px solid ${COLORS.midGray}`,
    padding: 'clamp(12px, 2vw, 16px) clamp(14px, 2.5vw, 18px)',
    overflow: 'hidden',
  },
  skeletonBlock: {
    backgroundColor: COLORS.lightGray,
    borderRadius: 6,
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(32,34,31,0.35)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 'clamp(12px, 5vw, 20px)',
    zIndex: 50,
  },
  dialog: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 'clamp(16px, 4vw, 24px)',
    maxWidth: 'clamp(280px, 90vw, 380px)',
    width: '100%',
    boxShadow: '0 12px 40px rgba(0,0,0,0.15)',
    boxSizing: 'border-box',
  },
  dialogText: { fontSize: 'clamp(12px, 2vw, 14px)', color: COLORS.textDark, marginBottom: 20, lineHeight: 1.5 },
  dialogActions: { display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' },
  dialogCancel: {
    border: `1px solid ${COLORS.midGray}`,
    backgroundColor: '#FFFFFF',
    color: COLORS.textDark,
    fontWeight: 600,
    fontSize: 'clamp(11px, 2vw, 13px)',
    padding: 'clamp(7px, 1vw, 9px) clamp(12px, 2vw, 16px)',
    borderRadius: 10,
    cursor: 'pointer',
  },
  printOrderBtn: {
    border: `1px solid ${COLORS.brand}`,
    backgroundColor: '#FFFFFF',
    color: COLORS.brand,
    fontSize: 'clamp(11px, 2vw, 13px)',
    fontWeight: 700,
    padding: 'clamp(8px, 1.5vw, 9px) clamp(10px, 2vw, 12px)',
    borderRadius: 10,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flex: '1 1 auto',
  },
  printDeliveryBtn: {
    border: '1px solid #7C3AED',
    backgroundColor: '#FFFFFF',
    color: '#7C3AED',
    fontSize: 'clamp(11px, 2vw, 13px)',
    fontWeight: 700,
    padding: 'clamp(8px, 1.5vw, 9px) clamp(10px, 2vw, 12px)',
    borderRadius: 10,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flex: '1 1 auto',
  },
  dialogConfirm: {
    border: 'none',
    backgroundColor: COLORS.danger,
    color: '#FFFFFF',
    fontWeight: 600,
    fontSize: 'clamp(11px, 2vw, 13px)',
    padding: 'clamp(7px, 1vw, 9px) clamp(12px, 2vw, 16px)',
    borderRadius: 10,
    cursor: 'pointer',
  },
};