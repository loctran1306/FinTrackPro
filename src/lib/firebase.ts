import { getApp } from '@react-native-firebase/app';
import {
  AuthorizationStatus,
  getToken,
} from '@react-native-firebase/messaging';
import {
  getMessaging,
  onTokenRefresh,
  registerDeviceForRemoteMessages,
  requestPermission,
} from '@react-native-firebase/messaging';

export const registerNotificationFirebase = async () => {
  const app = getApp();
  const messaging = getMessaging(app);
  try {
    await registerDeviceForRemoteMessages(messaging);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.warn('Push registration failed:', message);
    return null;
  }

  // 1. Xin quyền thông báo (bắt buộc trên iOS)
  const authStatus = await requestPermission(messaging);
  const enabled =
    authStatus === AuthorizationStatus.AUTHORIZED ||
    authStatus === AuthorizationStatus.PROVISIONAL;

  if (enabled) {
    // 2. Lấy Token từ Firebase
    const token = await getToken(messaging);
    return token;
  }
  return null;
};

export const watchFirebaseToken = (onToken: (token: string) => void) =>
  onTokenRefresh(getMessaging(getApp()), onToken);
