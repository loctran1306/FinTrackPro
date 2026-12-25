import { supabase } from '@/lib/supabase';
import { Platform } from 'react-native';
import {
  getDeviceName,
  getModel,
  getSystemVersion,
  getUniqueId,
  getVersion,
} from 'react-native-device-info';

export type LoginDevice = {
  device_id: string;
  device_name: string | null;
  current: boolean;
  model: string | null;
  platform: string | null;
  os_version: string | null;
  app_version: string | null;
  last_seen: string | null;
  logins: { ip: string | null; logged_in_at: string }[];
  credential: {
    id: string;
    prefix: string;
    created_at: string;
    last_used_at: string | null;
    expires_at: string | null;
  } | null;
};

async function register(userId: string, token?: string) {
  const deviceId = (await getUniqueId()).trim();
  if (!deviceId || deviceId.toLowerCase() === 'unknown') {
    throw new Error('Missing device identifier');
  }
  const model = getModel();
  const name = (await getDeviceName().catch(() => '')).trim();
  const { error } = await supabase.rpc('register_login_device', {
    p_expected_user: userId,
    p_device_id: deviceId,
    p_device_name:
      (!name || name.toLowerCase() === 'unknown' ? model : name) || Platform.OS,
    p_platform: Platform.OS,
    p_model: model,
    p_os_version: getSystemVersion(),
    p_app_version: getVersion(),
    p_fcm_token: token ?? null,
  });
  if (error) throw error;
}

async function list(userId: string): Promise<LoginDevice[]> {
  // Retry registration if the initial login happened offline.
  await register(userId);
  const { data, error } = await supabase.rpc('list_login_devices');
  if (error || !Array.isArray(data)) throw new Error('Cannot list devices');
  return data;
}

async function issue(device: LoginDevice): Promise<string> {
  if (!device.current || device.credential) {
    throw new Error('Device not eligible');
  }
  const { data, error } = await supabase.rpc('create_webhook_credential', {
    p_device_id: device.device_id,
  });
  if (
    error ||
    typeof data !== 'string' ||
    !/^ftp_wh_[a-f0-9]{64}$/.test(data)
  ) {
    throw new Error('Cannot issue credential');
  }
  return data;
}

async function revoke(credentialId: string, confirmed: boolean) {
  if (!confirmed) throw new Error('Confirmation required');
  const { error } = await supabase.rpc('revoke_webhook_credential', {
    p_credential_id: credentialId,
    p_confirm: confirmed,
  });
  if (error) throw new Error('Cannot revoke credential');
}

// Keep retrying transient failures for this session while connected. A new
// token supersedes any pending retry, and in-flight updates stay serialized.
export function maintainDeviceRegistration(userId: string) {
  let stopped = false;
  let running = false;
  let nextToken: string | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 3000;
  const run = async () => {
    if (stopped || running) return;
    running = true;
    const token = nextToken;
    try {
      await register(userId, token);
      delay = 3000;
    } catch (error) {
      // Retrying a denied session or an invalid payload cannot fix it.
      const code = (error as { code?: string } | null)?.code;
      if (code === '42501' || code === '22023') return;
      if (!stopped && token === nextToken) {
        retry = setTimeout(run, delay);
        delay = Math.min(delay * 2, 60000);
      }
    } finally {
      running = false;
      if (!stopped && nextToken !== token) run();
    }
  };
  run();
  return {
    setToken(token: string) {
      if (stopped || token === nextToken) return;
      nextToken = token;
      if (retry) clearTimeout(retry);
      delay = 3000;
      run();
    },
    stop() {
      stopped = true;
      if (retry) clearTimeout(retry);
    },
  };
}

// A final registration can recover a missed login before Supabase removes
// the session. Push cleanup must not prevent logout during a network outage.
async function prepareLogout(userId: string) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  try {
    await Promise.race([
      (async () => {
        await register(userId).catch(() => undefined);
        if (expired) return;
        const { error } = await supabase.rpc('prepare_device_logout', {
          p_expected_user: userId,
        });
        if (error) throw error;
      })(),
      new Promise<void>(resolve => {
        timeout = setTimeout(resolve, 3000);
      }),
    ]);
  } finally {
    expired = true;
    if (timeout) clearTimeout(timeout);
  }
}

export const deviceService = { register, list, issue, revoke, prepareLogout };
