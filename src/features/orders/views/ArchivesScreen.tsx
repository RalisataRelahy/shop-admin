import OrdersScreen from './OrdersScreen';

/** Réutilise la liste des commandes avec le seul filtre des archives. */
export default function ArchivesScreen(): React.JSX.Element {
  return <OrdersScreen view="archived" />;
}
