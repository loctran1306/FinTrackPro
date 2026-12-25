import { getDeviceName, getUniqueId } from 'react-native-device-info';
import { supabase } from '../src/lib/supabase';
import {
  deviceService,
  type LoginDevice,
} from '../src/services/device/device.service';

jest.mock('../src/lib/supabase', () => ({ supabase: { rpc: jest.fn() } }));
jest.mock('react-native-device-info', () => ({
  getDeviceName: jest.fn().mockResolvedValue('Phone A'),
  getUniqueId: jest.fn().mockResolvedValue('device-A'),
  getModel: () => 'iPhone',
  getSystemVersion: () => '26',
  getVersion: () => '1.0',
}));

const rpc = supabase.rpc as jest.Mock;
const current = {
  device_id: 'device-A',
  current: true,
  credential: null,
} as LoginDevice;
beforeEach(() => {
  jest.clearAllMocks();
  rpc.mockReset();
});

test('registers without Firebase, sends hardware info, and never supplies login IP or session ID', async () => {
  rpc.mockResolvedValueOnce({ error: null });
  await deviceService.register('owner');
  expect(rpc).toHaveBeenCalledWith('register_login_device', {
    p_expected_user: 'owner',
    p_device_id: 'device-A',
    p_device_name: 'Phone A',
    p_platform: 'ios',
    p_model: 'iPhone',
    p_os_version: '26',
    p_app_version: '1.0',
    p_fcm_token: null,
  });
});

test('unavailable name falls back to model, unknown device ID is not shared across phones', async () => {
  (getDeviceName as jest.Mock).mockRejectedValueOnce(new Error('unavailable'));
  rpc.mockResolvedValueOnce({ error: null });
  await deviceService.register('owner', 'push');
  expect(rpc).toHaveBeenCalledWith(
    'register_login_device',
    expect.objectContaining({ p_device_name: 'iPhone', p_fcm_token: 'push' }),
  );
  (getUniqueId as jest.Mock).mockResolvedValueOnce('unknown');
  await expect(deviceService.register('owner')).rejects.toThrow();
  expect(rpc).toHaveBeenCalledTimes(1);
});

test('registers before listing and stops on a stale login', async () => {
  rpc
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ data: [current] });
  expect(await deviceService.list('owner')).toEqual([current]);
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    'register_login_device',
    'list_login_devices',
  ]);
  rpc.mockResolvedValueOnce({ error: new Error('stale') });
  await expect(deviceService.list('other')).rejects.toThrow();
  expect(rpc).toHaveBeenCalledTimes(3);
});

test('key creation is limited to this device and deletion requires confirmation', async () => {
  const key = 'ftp_wh_' + '1'.repeat(64);
  await expect(
    deviceService.issue({ ...current, current: false }),
  ).rejects.toThrow();
  await expect(
    deviceService.issue({
      ...current,
      credential: { id: 'old' } as LoginDevice['credential'],
    }),
  ).rejects.toThrow();
  await expect(deviceService.revoke('old', false)).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
  rpc
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ data: key });
  await deviceService.revoke('old', true);
  expect(await deviceService.issue(current)).toEqual(key);
  expect(rpc.mock.calls).toEqual([
    ['revoke_webhook_credential', { p_credential_id: 'old', p_confirm: true }],
    ['create_webhook_credential', { p_device_id: 'device-A' }],
  ]);
});

test('registration retries beyond the original limit, stops at logout and uses the newest push token', async () => {
  jest.useFakeTimers();
  const {
    maintainDeviceRegistration,
  } = require('../src/services/device/device.service');
  try {
    rpc.mockRejectedValue(new Error('offline'));
    const reg = maintainDeviceRegistration('A');
    await jest.advanceTimersByTimeAsync(21000);
    expect(rpc).toHaveBeenCalledTimes(4);
    rpc.mockResolvedValue({ error: null });
    reg.setToken('new');
    await jest.advanceTimersByTimeAsync(60000);
    expect(rpc).toHaveBeenCalledTimes(5);
    expect(rpc.mock.calls[4][1]).toMatchObject({
      p_expected_user: 'A',
      p_fcm_token: 'new',
    });
    rpc.mockRejectedValue(new Error('offline'));
    reg.setToken('rotate');
    await jest.advanceTimersByTimeAsync(1);
    reg.stop();
    reg.setToken('late');
    await jest.advanceTimersByTimeAsync(60000);
    expect(rpc).toHaveBeenCalledTimes(6);
  } finally {
    jest.useRealTimers();
  }
});

test('logout retries a missed login and binds legacy delivery until Auth ends the session', async () => {
  rpc.mockResolvedValue({ error: null });
  await deviceService.prepareLogout('A');
  expect(rpc.mock.calls.map(call => call[0])).toEqual([
    'register_login_device',
    'prepare_device_logout',
  ]);
  expect(rpc.mock.calls[1][1]).toEqual({ p_expected_user: 'A' });
});

test('a delayed logout retry cannot prepare a new session after the timeout', async () => {
  jest.useFakeTimers();
  try {
    let finish!: (result: unknown) => void;
    rpc.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const request = deviceService.prepareLogout('A');
    await jest.advanceTimersByTimeAsync(3100);
    await request;
    finish({ error: null });
    await jest.advanceTimersByTimeAsync(0);
    expect(rpc).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test.each(['42501', '22023'])(
  'does not retry permanent registration error %s',
  async code => {
    jest.useFakeTimers();
    const {
      maintainDeviceRegistration,
    } = require('../src/services/device/device.service');
    try {
      rpc.mockResolvedValue({ error: { code } });
      const reg = maintainDeviceRegistration('A');
      await jest.advanceTimersByTimeAsync(120000);
      expect(rpc).toHaveBeenCalledTimes(1);
      reg.setToken('refreshed');
      await jest.advanceTimersByTimeAsync(120000);
      expect(rpc).toHaveBeenCalledTimes(2);
      reg.stop();
    } finally {
      jest.useRealTimers();
    }
  },
);

jest.mock('react-native-config', () => ({}));
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: { configure: jest.fn(), signOut: jest.fn() },
}));

test('Auth failure leaves the active session eligible for push registration', async () => {
  const { signOut } = require('../src/services/auth/auth.service');
  const logout = jest.fn().mockResolvedValue({ error: new Error('offline') });
  Object.assign(supabase, { auth: { signOut: logout } });
  rpc.mockResolvedValue({ error: null });
  expect(await signOut('A')).toMatchObject({ success: false });
  expect(logout).toHaveBeenCalledWith({ scope: 'local' });
  await deviceService.register('A', 'next-token');
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    'register_login_device',
    'prepare_device_logout',
    'register_login_device',
  ]);
});
