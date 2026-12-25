import React, { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Clipboard,
  ScrollView,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import Config from 'react-native-config';
import { useTranslation } from 'react-i18next';
import AppButton from '@/components/button/AppButton';
import AppHeader from '@/components/common/AppHeader';
import AppModal from '@/components/common/AppModal';
import Screen from '@/components/common/Screen';
import {
  deviceService,
  type LoginDevice,
} from '@/services/device/device.service';
import { useAppSelector } from '@/store/hooks';
import { Box, Text } from '@/theme/components';
import { RADIUS } from '@/theme/constant';
import { toast } from '@/utils/toast';

const webhookUrl = `${Config.NEXT_PUBLIC_SUPABASE_URL?.replace(
  /\/$/,
  '',
)}/functions/v1/bank-webhook`;

export default function LoginDevicesScreen() {
  const userId = useAppSelector(state => state.auth.session?.user.id);
  return (
    <Screen>{userId && <DeviceManager key={userId} userId={userId} />}</Screen>
  );
}

function DeviceManager({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation();
  const [devices, setDevices] = useState<LoginDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const active = useRef(false);
  const busy = useRef(false);
  const date = (value: string) =>
    new Date(value).toLocaleString(i18n.language === 'vi' ? 'vi-VN' : 'en-US');

  const refresh = useCallback(async () => {
    if (!active.current || busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const rows = await deviceService.list(userId);
      if (active.current) {
        setDevices(rows);
        setFailed(false);
      }
    } catch {
      setFailed(true);
      setDevices([]);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      active.current = true;
      refresh();
      const sub = AppState.addEventListener('change', state => {
        if (state !== 'active') setSecret(null);
        else refresh();
      });
      return () => {
        active.current = false;
        sub.remove();
        setSecret(null);
      };
    }, [refresh]),
  );

  const changeKey = async (action: () => Promise<string | void>) => {
    if (!active.current || busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const value = await action();
      if (!active.current || AppState.currentState !== 'active') return;
      if (value) {
        setCopied(false);
        setSecret(value);
      } else {
        toast.success(t('devices.removed'));
      }
    } catch {
      if (active.current) toast.error(t('devices.change_failed'));
    } finally {
      busy.current = false;
      // Also reconcile a lost response after a successful commit.
      await refresh();
    }
  };

  const confirmRemoval = (device: LoginDevice) => {
    const credential = device.credential;
    if (!credential) return;
    Alert.alert(
      t('devices.confirm_title'),
      t('devices.confirm_body', {
        name: device.device_name || device.device_id,
        prefix: credential.prefix,
      }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('devices.remove'),
          style: 'destructive',
          onPress: () =>
            changeKey(() => deviceService.revoke(credential.id, true)),
        },
      ],
    );
  };

  const close = () => setSecret(null);
  return (
    <>
      <AppHeader title={t('devices.title')} />
      <ScrollView>
        <Box padding="m" gap="m">
          <Text variant="caption" color="text">
            {t('devices.info')}
          </Text>
          {loading && <ActivityIndicator />}
          {failed && <Text color="danger">{t('devices.failed')}</Text>}
          {devices.map(device => {
            const key = device.credential;
            const details = [
              device.platform === 'ios'
                ? 'iOS'
                : device.platform === 'android'
                ? 'Android'
                : null,
              device.os_version,
              device.model,
              device.app_version && 'v' + device.app_version,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <Box
                key={device.device_id}
                backgroundColor="card"
                padding="m"
                borderRadius={RADIUS.l}
                gap="s"
              >
                {device.current && (
                  <Text variant="label" color="primary">
                    {t('devices.current')}
                  </Text>
                )}
                <Text variant="subheader">
                  {device.device_name || device.model || t('devices.unnamed')}
                </Text>
                {!!details && <Text variant="caption">{details}</Text>}
                <Text variant="caption" selectable>
                  ID · {device.device_id}
                </Text>
                {!!device.logins.length && (
                  <>
                    <Text variant="subheader" marginTop="s">
                      {t('devices.history')}
                    </Text>
                    {device.logins.map((entry, index) => (
                      <Text key={index} variant="caption" color="text">
                        {date(entry.logged_in_at)} ·{' '}
                        {entry.ip || t('devices.no_ip')}
                      </Text>
                    ))}
                  </>
                )}
                <Box
                  marginTop="s"
                  gap="s"
                  padding="sm"
                  backgroundColor="main"
                  borderRadius={RADIUS.m}
                >
                  {key ? (
                    <>
                      <Text variant="subheader">{key.prefix}…</Text>
                      <Text variant="caption" color="text">
                        {t('devices.created', { date: date(key.created_at) })}
                      </Text>
                      <Text variant="caption" color="text">
                        {key.last_used_at
                          ? t('devices.used', { date: date(key.last_used_at) })
                          : t('devices.unused')}
                      </Text>
                      {key.expires_at && (
                        <Text variant="caption">
                          {t('devices.expires', { date: date(key.expires_at) })}
                        </Text>
                      )}
                      <AppButton
                        disabled={loading}
                        backgroundColor="white"
                        onPress={() => confirmRemoval(device)}
                      >
                        <Text textAlign="center" color="danger">
                          {t('devices.remove')}
                        </Text>
                      </AppButton>
                    </>
                  ) : device.current ? (
                    <>
                      <Text variant="caption" color="text">
                        {t('devices.limit')}
                      </Text>
                      <AppButton
                        backgroundColor="text"
                        disabled={loading}
                        onPress={() =>
                          changeKey(() => deviceService.issue(device))
                        }
                      >
                        <Text
                          variant="subheader"
                          textAlign="center"
                          color="card"
                        >
                          {t('devices.create')}
                        </Text>
                      </AppButton>
                    </>
                  ) : (
                    <Text variant="caption" color="text">
                      {t('devices.no_key')}
                    </Text>
                  )}
                </Box>
              </Box>
            );
          })}
          <AppButton disabled={loading} onPress={refresh}>
            <Text textAlign="center">{t('inbox.refresh')}</Text>
          </AppButton>
          <Box
            gap="s"
            backgroundColor="card"
            padding="m"
            borderRadius={RADIUS.l}
          >
            <Text variant="subheader">{t('devices.setup')}</Text>
            <Text selectable variant="caption" color="text">
              {webhookUrl}
            </Text>
            <AppButton
              backgroundColor="main"
              onPress={() => {
                Clipboard.setString(webhookUrl);
                toast.success(t('devices.copied'));
              }}
            >
              <Text textAlign="center">{t('devices.copy_url')}</Text>
            </AppButton>
            <Text variant="caption" color="text">
              {t('devices.instructions')}
            </Text>
          </Box>
        </Box>
      </ScrollView>
      <AppModal visible={!!secret} onClose={close}>
        <ScrollView>
          <Box gap="m">
            <Text variant="subheader">{t('devices.once')}</Text>
            <Text variant="caption" color="text">
              {t('devices.warning')}
            </Text>
            <Text selectable>{secret}</Text>
            <AppButton
              backgroundColor="text"
              onPress={() => {
                if (secret) {
                  Clipboard.setString(secret);
                  setCopied(true);
                }
              }}
            >
              <Text textAlign="center" color="card">
                {t(copied ? 'devices.copied' : 'devices.copy')}
              </Text>
            </AppButton>
            <AppButton onPress={close}>
              <Text textAlign="center">{t('devices.close')}</Text>
            </AppButton>
          </Box>
        </ScrollView>
      </AppModal>
    </>
  );
}
