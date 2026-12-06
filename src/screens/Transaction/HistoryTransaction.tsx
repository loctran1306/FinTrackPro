import ButtonIcon from '@/components/button/ButtonIcon';
import AppHeader from '@/components/common/AppHeader';
import AppIcon from '@/components/common/AppIcon';
import AppInput from '@/components/common/AppInput';
import Screen from '@/components/common/Screen';
import LoadingChildren from '@/components/loading/LoadingChildren';
import Transaction from '@/models/Transaction';
import {
  observeFilteredTransactionCount,
  observeFilteredTransactions,
  type TransactionFilter,
} from '@/services/watermelondb/wmTransaction.service';
import { useAppSelector } from '@/store/hooks';
import { useDebounce } from '@/hooks/useDebounce';
import { Theme } from '@/theme';
import { Box } from '@/theme/components';
import { SPACING } from '@/theme/constant';
import withObservables from '@nozbe/with-observables';
import { FlashList } from '@shopify/flash-list';
import { useTheme } from '@shopify/restyle';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import TransactionFilterBar from './components/TransactionFilterBar';
import TransactionItem from './components/TransactionItem';

const INITIAL_TAKE = 50;
const LOAD_MORE_COUNT = 50;

interface Props {
  transactions: Transaction[];
  transactionCount: number;
  onLoadMore: () => void;
  userId: string;
  filter: TransactionFilter;
  onFilterChange: (filter: TransactionFilter) => void;
  onSearchChange: (query: string) => void;
  activePreset: 'today' | 'this_week' | 'this_month' | 'last_month' | null;
  onPresetChange: (
    preset: 'today' | 'this_week' | 'this_month' | 'last_month' | null,
  ) => void;
}

const HistoryTransactionScreen = ({
  transactions,
  transactionCount = 0,
  onLoadMore,
  userId,
  filter,
  onFilterChange,
  onSearchChange,
  activePreset,
  onPresetChange,
}: Props) => {
  const { colors } = useTheme<Theme>();
  const { t } = useTranslation();
  const { bottom } = useSafeAreaInsets();

  const [showFilter, setShowFilter] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchText, setSearchText] = useState('');
  const debouncedSearchText = useDebounce(searchText, 250);
  const isFirstRender = useRef(true);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    onSearchChange(debouncedSearchText);
  }, [debouncedSearchText, onSearchChange]);

  const handleToggleSearch = useCallback(() => {
    setShowSearch(prev => {
      if (prev) {
        setSearchText('');
        onSearchChange('');
      }
      return !prev;
    });
  }, [onSearchChange]);

  const renderItem = useCallback(
    ({ item }: { item: Transaction }) => <TransactionItem transaction={item} />,
    [],
  );

  const ItemSeparator = useMemo(() => () => <Box height={SPACING.s} />, []);

  const hasMore = transactionCount > transactions.length;
  const handleEndReached = useCallback(() => {
    if (!hasMore) return;
    onLoadMore();
  }, [hasMore, onLoadMore]);

  return (
    <Screen edges={['top']}>
      <AppHeader
        title={t('finance.history_transaction')}
        rightButton={
          <Box flexDirection="row" alignItems="center" gap="s">
            <ButtonIcon
              icon={<AppIcon name="filter" size={18} color={colors.primary} />}
              onPress={() => setShowFilter(!showFilter)}
            />
            <ButtonIcon
              icon={
                <AppIcon
                  name="magnifying-glass"
                  size={18}
                  color={colors.primary}
                />
              }
              onPress={handleToggleSearch}
            />
          </Box>
        }
      />
      {showSearch && (
        <Box paddingHorizontal="m" paddingVertical="s">
          <AppInput
            icon="magnifying-glass"
            placeholder={t('filter.search_placeholder')}
            value={searchText}
            onChangeText={setSearchText}
            autoFocus
            returnKeyType="search"
            clearButtonMode="while-editing"
            noMargin
          />
        </Box>
      )}
      {showFilter && (
        <TransactionFilterBar
          userId={userId}
          filter={filter}
          onFilterChange={onFilterChange}
          activePreset={activePreset}
          onPresetChange={onPresetChange}
        />
      )}
      <Box flex={1}>
        <FlashList
          data={transactions}
          renderItem={renderItem}
          keyExtractor={item => item.id}
          extraData={transactions.length}
          ItemSeparatorComponent={ItemSeparator}
          onEndReached={handleEndReached}
          onEndReachedThreshold={0.3}
          ListFooterComponent={hasMore ? <LoadingChildren /> : null}
          contentContainerStyle={{
            paddingBottom: bottom,
          }}
        />
      </Box>
    </Screen>
  );
};

const enhance = withObservables(
  ['userId', 'takeCount', 'filter'],
  ({
    userId,
    takeCount,
    filter,
  }: {
    userId: string;
    takeCount: number;
    filter: TransactionFilter;
  }) => ({
    transactions: observeFilteredTransactions(userId || '', takeCount, filter),
    transactionCount: observeFilteredTransactionCount(userId || '', filter),
  }),
);

const EnhancedHistoryTransaction = enhance(HistoryTransactionScreen);

export default function HistoryTransaction() {
  const { session } = useAppSelector(state => state.auth);
  const [takeCount, setTakeCount] = useState(INITIAL_TAKE);
  const [filter, setFilter] = useState<TransactionFilter>({});
  const [activePreset, setActivePreset] = useState<
    'today' | 'this_week' | 'this_month' | 'last_month' | null
  >(null);

  const onLoadMore = useCallback(
    () => setTakeCount(c => c + LOAD_MORE_COUNT),
    [],
  );

  const handleFilterChange = useCallback((newFilter: TransactionFilter) => {
    setFilter(prev => ({
      ...newFilter,
      searchQuery:
        newFilter.searchQuery !== undefined
          ? newFilter.searchQuery
          : prev.searchQuery,
    }));
    setTakeCount(INITIAL_TAKE); // Reset pagination khi đổi filter
  }, []);

  const handleSearchChange = useCallback((query: string) => {
    const trimmed = query.trim();
    setFilter(prev => ({
      ...prev,
      searchQuery: trimmed || undefined,
    }));
    setTakeCount(INITIAL_TAKE);
  }, []);

  const userId = session?.user?.id ?? '';

  return (
    <EnhancedHistoryTransaction
      userId={userId}
      takeCount={takeCount}
      onLoadMore={onLoadMore}
      filter={filter}
      onFilterChange={handleFilterChange}
      onSearchChange={handleSearchChange}
      activePreset={activePreset}
      onPresetChange={setActivePreset}
    />
  );
}
