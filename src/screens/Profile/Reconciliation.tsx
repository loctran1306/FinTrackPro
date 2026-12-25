import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import AppHeader from '@/components/common/AppHeader';
import AppButton from '@/components/button/AppButton';
import Screen from '@/components/common/Screen';
import { Box, Text } from '@/theme/components';
import { useAppSelector } from '@/store/hooks';
import { toast } from '@/utils/toast';
import {
  type Conflict,
  type WalletChoice,
  type Resolution,
  loadConflicts,
  resolveConflict,
} from '@/services/sync/reconciliation';

export default function ReconciliationScreen() {
  const owner = useAppSelector(state => state.auth.session?.user.id);
  const enabled = useAppSelector(state => state.global.isSyncEnabled);
  const { t } = useTranslation();
  return (
    <Screen>
      <AppHeader title={t('reconciliation.title')} />
      {owner && enabled ? (
        <Queue key={owner} owner={owner} />
      ) : (
        <Box padding="m">
          <Text>{t('reconciliation.disabled')}</Text>
        </Box>
      )}
    </Screen>
  );
}

function Queue({ owner }: { owner: string }) {
  const { t } = useTranslation();
  const [items, setItems] =
    useState<Awaited<ReturnType<typeof loadConflicts>>>();
  const [loading, setLoading] = useState(true);
  const active = useRef(false);
  const busy = useRef(false);
  const refresh = useCallback(async () => {
    if (busy.current || !active.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const data = await loadConflicts(owner);
      if (active.current) setItems(data);
    } catch {
      setItems(undefined);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [owner]);
  useFocusEffect(
    useCallback(() => {
      active.current = true;
      refresh();
      return () => {
        active.current = false;
      };
    }, [refresh]),
  );

  const resolve = async (row: Conflict, decision: Resolution) => {
    if (busy.current || !active.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const synced = await resolveConflict(owner, row, decision);
      if (!synced && active.current) toast.warning(t('reconciliation.resync'));
    } catch {
      if (active.current) toast.error(t('reconciliation.failed'));
    } finally {
      busy.current = false;
      await refresh();
    }
  };
  if (loading) return <ActivityIndicator />;
  return (
    <ScrollView>
      <Box padding="m" gap="m">
        {!items ? (
          <Text>{t('reconciliation.failed')}</Text>
        ) : !items.rows.length ? (
          <Text>{t('reconciliation.empty')}</Text>
        ) : (
          items.rows.map(row => (
            <Review
              key={row.id}
              row={row}
              wallets={items.wallets}
              decide={decision => resolve(row, decision)}
            />
          ))
        )}
        <AppButton onPress={refresh}>
          <Text>{t('reconciliation.reload')}</Text>
        </AppButton>
      </Box>
    </ScrollView>
  );
}

function Review({
  row,
  wallets,
  decide,
}: {
  row: Conflict;
  wallets: WalletChoice[];
  decide: (decision: Resolution) => void;
}) {
  const { t, i18n } = useTranslation();
  const [source, setSource] = useState('');
  const [destination, setDestination] = useState('');
  const { kind, draft } = row;
  const transfer = draft.type === 'transfer';
  const locale = i18n.language === 'vi' ? 'vi-VN' : 'en-US';
  const value =
    draft.adjustment_target_vnd ?? Math.round((draft.amount ?? 0) * 1000);
  const pick = (to: boolean) => (
    <Box gap="xs">
      <Text variant="caption">
        {t(to ? 'reconciliation.to' : 'reconciliation.from')}
      </Text>
      {wallets.map(w => {
        const selected = (to ? destination : source) === w.id;
        return (
          <AppButton
            key={w.id}
            backgroundColor={selected ? 'highlight' : 'main'}
            accessibilityState={{ selected }}
            onPress={() => (to ? setDestination(w.id) : setSource(w.id))}
          >
            <Text>
              {selected ? '✓ ' : ''}
              {w.name}
            </Text>
          </AppButton>
        );
      })}
    </Box>
  );
  const dismiss = () => {
    if (kind !== 'transaction') return decide({ action: 'dismiss' });
    Alert.alert(t('reconciliation.discard'), t('reconciliation.confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.confirm'),
        style: 'destructive',
        onPress: () => decide({ action: 'dismiss' }),
      },
    ]);
  };
  return (
    <Box padding="m" gap="s" backgroundColor="card">
      <Text variant="subheader">{t(`reconciliation.${kind}` as const)}</Text>
      {kind === 'wallet' ? (
        <Text>{draft.display_name}</Text>
      ) : (
        <>
          <Text>
            {kind === 'transaction' && draft.type
              ? t(`finance.${draft.type}` as const)
              : t('reconciliation.target')}{' '}
            · {value.toLocaleString(locale)} ₫
          </Text>
          {!!draft.note && <Text>{draft.note}</Text>}
          {!!draft.date && (
            <Text variant="caption">
              {new Date(draft.date).toLocaleString(locale)}
            </Text>
          )}
        </>
      )}
      {kind === 'transaction' && (
        <>
          {!wallets.length && <Text>{t('reconciliation.no_wallet')}</Text>}
          {pick(false)}
          {transfer && pick(true)}
          <AppButton
            backgroundColor="primary"
            disabled={
              !source || (transfer && (!destination || source === destination))
            }
            onPress={() =>
              decide({
                action: 'post',
                source,
                destination: destination || undefined,
              })
            }
          >
            <Text>{t('reconciliation.post')}</Text>
          </AppButton>
        </>
      )}
      <AppButton onPress={dismiss}>
        <Text>
          {t(
            kind === 'transaction'
              ? 'reconciliation.discard'
              : 'reconciliation.dismiss',
          )}
        </Text>
      </AppButton>
    </Box>
  );
}
