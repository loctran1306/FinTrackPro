import React from 'react';
import { Alert, AppState } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import LoginDevicesScreen from '../src/screens/Profile/LoginDevices';
import { deviceService } from '../src/services/device/device.service';

jest.mock('react-native-config', () => ({
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.invalid',
}));
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: React.EffectCallback) =>
    require('react').useEffect(effect, [effect]),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'vi' } }),
}));
jest.mock('../src/store/hooks', () => ({ useAppSelector: () => 'owner' }));
jest.mock('../src/utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../src/services/device/device.service', () => ({
  deviceService: { list: jest.fn(), issue: jest.fn(), revoke: jest.fn() },
}));
jest.mock('../src/components/common/AppHeader', () => 'Header');
jest.mock('../src/components/common/Screen', () => 'Screen');
jest.mock('../src/components/common/AppModal', () => 'ModalPanel');
jest.mock('../src/components/button/AppButton', () => 'Button');
jest.mock('../src/theme/components', () => ({ Text: 'Label', Box: 'Box' }));

test('UI shows the key once, hides it on background and waits for delete confirmation before allowing replacement', async () => {
  const key = 'ftp_wh_' + '2'.repeat(64);
  const device = {
    current: true,
    device_id: 'phone',
    device_name: 'Demo',
    logins: [],
    credential: null,
  };
  const issued = {
    ...device,
    credential: {
      id: 'c1',
      prefix: key.slice(0, 15),
      created_at: '2026-01-01',
    },
  };
  const list = deviceService.list as jest.Mock;
  list
    .mockResolvedValueOnce([device])
    .mockResolvedValueOnce([issued])
    .mockResolvedValueOnce([issued])
    .mockResolvedValueOnce([device]);
  (deviceService.issue as jest.Mock).mockResolvedValue(key);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const events = jest.spyOn(AppState, 'addEventListener');
  const initialState = AppState.currentState;
  AppState.currentState = 'active';
  let tree!: renderer.ReactTestRenderer;
  try {
    await act(async () => {
      tree = renderer.create(<LoginDevicesScreen />);
    });
    const button = (name: string) =>
      tree.root.findByProps({ children: name }).parent!;
    await act(async () => {
      await button('devices.create').props.onPress();
    });
    expect(JSON.stringify(tree.toJSON())).toContain(key);
    const listener = events.mock.calls.find(
      ([event]) => event === 'change',
    )![1] as (state: string) => void;
    await act(async () => {
      listener('background');
    });
    expect(JSON.stringify(tree.toJSON())).not.toContain(key);
    await act(async () => {
      listener('active');
    });
    expect(JSON.stringify(tree.toJSON())).not.toContain(key);
    expect(
      tree.root.findAllByProps({ children: 'devices.create' }),
    ).toHaveLength(0);
    button('devices.remove').props.onPress();
    expect(alert.mock.calls[0][2]?.[0].style).toBe('cancel');
    expect(deviceService.revoke).not.toHaveBeenCalled();
    button('devices.remove').props.onPress();
    await act(async () => {
      await alert.mock.calls[1][2]?.[1].onPress?.();
    });
    expect(deviceService.revoke).toHaveBeenCalledWith('c1', true);
    expect(button('devices.create').props.disabled).toBe(false);
    expect(deviceService.issue).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => tree?.unmount());
    AppState.currentState = initialState;
    jest.restoreAllMocks();
  }
});
