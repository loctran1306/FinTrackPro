import { setSyncEnabled } from '../src/store/global/global.slice';
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import type { Session } from '@supabase/supabase-js';
import App from '../src/App';
import { store } from '../src/store/store';
import { clearSession, setSession } from '../src/store/auth/auth.slice';
import { detachDatabase } from '../src/models';
import { getWalletsThunk } from '../src/store/wallet/wallet.thunk';
import { useWalletsRealtime } from '../src/hooks/useWalletsRealtime';

jest.mock('../src/models', () => ({ detachDatabase: jest.fn() }));
jest.mock('../src/lib/storage', () => ({
  storageUtils: { getTheme: () => 'system' },
}));
jest.mock('../src/lib/firebase', () => ({}));
jest.mock('../src/lib/supabase', () => ({}));
jest.mock('../src/locales', () => ({}));
jest.mock('../src/navigation/RootNavigator', () => ({
  RootNavigator: 'Navigation',
}));
jest.mock('../src/hooks/useWalletsRealtime', () => ({
  useWalletsRealtime: jest.fn(),
}));
jest.mock('../src/components/Toast/ToastConfig', () => ({}));
jest.mock('../src/services/device/device.service', () => ({
  maintainDeviceRegistration: () => ({ stop: jest.fn() }),
}));
jest.mock('../src/services/notifee/scheduleDailyReminder', () => ({
  scheduleDailyReminder: jest.fn().mockResolvedValue(null),
}));
jest.mock('react-native-bootsplash', () => ({
  hide: jest.fn().mockResolvedValue(null),
}));
jest.mock('react-native-toast-message', () => 'Toast');
jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: 'GestureRoot',
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: 'SafeArea',
  useSafeAreaInsets: () => ({ top: 0 }),
}));
jest.mock('@gorhom/bottom-sheet', () => ({
  BottomSheetModalProvider: 'SheetRoot',
}));
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: () => jest.fn(),
}));
jest.mock('expo-updates', () => ({}));

test('app resets the previous account and ignores stale wallet requests after logout', async () => {
  let tree!: renderer.ReactTestRenderer;
  const session = (id: string) => ({ user: { id } } as Session);
  const wallet = {
    id: 'w',
    display_name: 'A',
    wallet_type: 'cash',
    current_balance: 1,
    credit_limit: 0,
  };
  await act(async () => {
    tree = renderer.create(<App />);
  });
  expect(tree.toJSON()).toBeTruthy();
  await act(async () => {
    store.dispatch(setSession(session('A')));
    store.dispatch(getWalletsThunk.pending('first', 'A'));
    store.dispatch(getWalletsThunk.fulfilled([wallet], 'first', 'A'));
    store.dispatch(getWalletsThunk.pending('late', 'A'));
  });
  expect(store.getState().wallet.wallets).toEqual([wallet]);
  await act(async () => {
    store.dispatch(setSyncEnabled(false));
    store.dispatch(clearSession());
    store.dispatch(setSession(session('B')));
    store.dispatch(getWalletsThunk.fulfilled([wallet], 'late', 'A'));
  });
  expect(store.getState().global.isSyncEnabled).toBe(true);
  expect(detachDatabase).toHaveBeenCalledTimes(1);
  expect(store.getState().wallet.wallets).toBeNull();
  expect(useWalletsRealtime).toHaveBeenLastCalledWith('B');
  await act(async () => tree.unmount());
});
