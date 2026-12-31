import { ThemeProvider } from '@shopify/restyle';
import React, { useEffect, useMemo, useRef } from 'react';
import {
  AppState,
  AppStateStatus,
  LogBox,
  Platform,
  StatusBar,
  useColorScheme,
} from 'react-native';
import RNBootSplash from 'react-native-bootsplash';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import { Provider } from 'react-redux';

import * as Updates from 'expo-updates';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { RootNavigator } from '@navigation/RootNavigator';
import NetInfo, { NetInfoState } from '@react-native-community/netinfo';
import { darkTheme, theme } from '@theme';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Toast from 'react-native-toast-message';
import { toastConfig } from './components/Toast/ToastConfig';
import { useWalletsRealtime } from './hooks/useWalletsRealtime';
import {
  registerNotificationFirebase,
  watchFirebaseToken,
} from './lib/firebase';
import { checkSessionAndToken } from './lib/supabase';
import './locales';
import { maintainDeviceRegistration } from './services/device/device.service';
import { scheduleDailyReminder } from './services/notifee/scheduleDailyReminder';
import { clearSession, setSession } from './store/auth/auth.slice';
import { setNetworkStatus } from './store/global/global.slice';
import { useAppDispatch, useAppSelector } from './store/hooks';
import { store } from './store/store';

const AppContent = () => {
  const { top: topSafeArea } = useSafeAreaInsets();
  const systemDarkMode = useColorScheme() === 'dark';
  const isNetworkConnectedRef = useRef(true);

  const themeMode = useAppSelector(state => state.global.theme);
  const { session } = useAppSelector(state => state.auth);
  const dispatch = useAppDispatch();
  const connected = useAppSelector(state => state.global.isNetworkConnected);

  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;

    async function applyUpdate() {
      try {
        const update = await Updates.checkForUpdateAsync();
        if (update.isAvailable || update.isRollBackToEmbedded) {
          const fetched = await Updates.fetchUpdateAsync();
          if (fetched.isNew || fetched.isRollBackToEmbedded) {
            await Updates.reloadAsync();
          }
        }
      } catch (error) {
        console.warn(`Error fetching latest Expo update: ${error}`);
      }
    }

    applyUpdate();
  }, []);

  // Realtime wallets - chạy ở App level để không bị unmount khi navigate (tránh lỗi đăng ký lại)
  useWalletsRealtime(session?.user?.id);
  // Logic xác định theme nào sẽ được dùng
  const resolvedDarkMode = useMemo(() => {
    if (themeMode === 'system') return systemDarkMode;
    return themeMode === 'dark';
  }, [systemDarkMode, themeMode]);

  const activeTheme = resolvedDarkMode ? darkTheme : theme;

  useEffect(() => {
    LogBox.ignoreLogs([
      'Sending `onAnimatedValueUpdate` with no listeners registered.',
    ]);

    // SplashScreen owns session restoration. Permissions and push registration
    // must never hold the native splash open.
    RNBootSplash.hide({ fade: true }).catch(console.error);
    scheduleDailyReminder().catch(console.error);
  }, []);

  useEffect(() => {
    const userId = session?.user.id;
    if (!userId || !connected) return;
    const registration = maintainDeviceRegistration(userId);
    let unsubscribe: (() => void) | undefined;
    if (Platform.OS === 'android') {
      let refreshed = false;
      try {
        unsubscribe = watchFirebaseToken(token => {
          refreshed = true;
          registration.setToken(token);
        });
      } catch {
        console.warn('Push token listener unavailable');
      }
      registerNotificationFirebase()
        .then(token => {
          if (token && !refreshed) registration.setToken(token);
        })
        .catch(() => console.warn('Push token registration unavailable'));
    }
    return () => {
      registration.stop();
      unsubscribe?.();
    };
  }, [session, connected]);

  useEffect(() => {
    // Only login and splash may open a new account. Ignore stale callbacks
    // after logout and never mount a new user on the previous user's file.
    let cancelled = false;
    const refresh = async () => {
      const before = store.getState().auth.session;
      if (!before) return;
      const result = await checkSessionAndToken();
      if (
        cancelled ||
        before !== store.getState().auth.session ||
        result.isOffline
      )
        return;
      if (result.session?.user.id !== before.user.id) {
        dispatch(clearSession());
        return;
      }
      dispatch(setSession(result.session));
      const { syncData } = require('@/services/sync/syncDataSupabase');
      syncData().catch(console.error);
    };
    const appState = AppState.addEventListener(
      'change',
      (state: AppStateStatus) => {
        if (state === 'active') refresh().catch(console.error);
      },
    );
    const unsubscribe = NetInfo.addEventListener((state: NetInfoState) => {
      const isConnected =
        !!state.isConnected && state.isInternetReachable !== false;
      const wasConnected = isNetworkConnectedRef.current;
      isNetworkConnectedRef.current = isConnected;
      dispatch(setNetworkStatus({ isConnected }));
      if (!wasConnected && isConnected) refresh().catch(console.error);
    });
    return () => {
      cancelled = true;
      appState.remove();
      unsubscribe();
    };
  }, [dispatch]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider theme={activeTheme}>
        <BottomSheetModalProvider>
          <StatusBar
            barStyle={resolvedDarkMode ? 'light-content' : 'dark-content'}
            backgroundColor={activeTheme.colors.main}
            translucent
          />
          <RootNavigator isDarkMode={resolvedDarkMode} />
          <Toast config={toastConfig} topOffset={topSafeArea + 10} />
        </BottomSheetModalProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
};

const App = () => {
  return (
    <SafeAreaProvider>
      <Provider store={store}>
        <AppContent />
      </Provider>
    </SafeAreaProvider>
  );
};

export default App;
