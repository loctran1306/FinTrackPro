import { supabase } from '@/lib/supabase';
import { syncData } from '@/services/sync/syncDataSupabase';
import { useAppSelector } from '@/store/hooks';
import { useEffect } from 'react';
import { AppState } from 'react-native';

const MAX_RETRY = 3;
const RETRY_DELAY_MS = 3000;
const STABILIZE_DELAY_MS = 1500;
const ERROR_STATUSES = ['CLOSED', 'CHANNEL_ERROR', 'TIMED_OUT'];

export const useWalletsRealtime = (userId: string | undefined) => {
  const { isNetworkConnected } = useAppSelector(state => state.global);
  useEffect(() => {
    if (!userId || !isNetworkConnected) return;

    // Every subscription, retry and foreground event belongs to this account.
    let channel: ReturnType<typeof supabase.channel> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    let closed = false;

    const disconnect = () => {
      if (timer) clearTimeout(timer);
      const previous = channel;
      channel = undefined;
      if (previous) {
        supabase.removeChannel(previous).catch(() => undefined);
      }
    };

    const connect = (delay: number) => {
      if (closed) return;
      disconnect();
      timer = setTimeout(() => {
        if (closed) return;
        const retry = () => {
          if (retries < MAX_RETRY) connect(RETRY_DELAY_MS * ++retries);
        };
        try {
          const current = supabase.channel(`wallets_realtime_${userId}`);
          channel = current;
          current
            .on(
              'postgres_changes',
              {
                event: '*',
                schema: 'public',
                table: 'wallets',
                filter: `user_id=eq.${userId}`,
              },
              async () => {
                if (current === channel && !closed) await syncData();
              },
            )
            .subscribe(status => {
              if (current !== channel || closed) return;
              if (status === 'SUBSCRIBED') retries = 0;
              else if (ERROR_STATUSES.includes(status)) retry();
            });
        } catch {
          retry();
        }
      }, delay);
    };

    connect(STABILIZE_DELAY_MS);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        retries = 0;
        connect(STABILIZE_DELAY_MS);
      }
    });
    return () => {
      closed = true;
      sub.remove();
      disconnect();
    };
  }, [isNetworkConnected, userId]);
};
