import { activateDatabase } from '@/models';
import AppButton from '@/components/button/AppButton';
import AppIcon from '@/components/common/AppIcon';
import Screen from '@/components/common/Screen';
import LoadingWithLogo from '@/components/loading/LoadingWithLogo';
import { signInWithGoogle } from '@/services/auth/auth.service';
import { setSession } from '@/store/auth/auth.slice';
import { useAppDispatch } from '@/store/hooks';
import { getTransactionsThunk } from '@/store/transaction/transaction.thunk';
import {
  getFinanceOverviewThunk,
  getWalletsThunk,
} from '@/store/wallet/wallet.thunk';
import { Theme } from '@/theme';
import { RADIUS } from '@/theme/constant';
import { toast } from '@/utils/toast';
import { useTheme } from '@shopify/restyle';
import { Box, Text } from '@theme/components';
import type { Session } from '@supabase/supabase-js';
import React, { useCallback, useRef, useState } from 'react';
import { Image, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

export default function LoginScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme<Theme>();
  const dispatch = useAppDispatch();
  const [loading, setLoading] = useState(false);
  const [loginComplete, setLoginComplete] = useState(false);
  const loginResultRef = useRef<{
    session: Session | null;
    error: string | null;
  } | null>(null);

  const handleLogin = async () => {
    setLoading(true);
    setLoginComplete(false);
    loginResultRef.current = null;

    try {
      const { session, error } = await signInWithGoogle();
      loginResultRef.current = { session, error };
    } catch (error) {
      console.log(error);
      loginResultRef.current = {
        session: null,
        error: t('auth.system_error'),
      };
    } finally {
      // API đã trả về kết quả (dù thành công hay thất bại)
      setLoginComplete(true);
    }
  };

  const handleProgressComplete = useCallback(async () => {
    const result = loginResultRef.current;
    if (!result) {
      setLoading(false);
      setLoginComplete(false);
      return;
    }

    if (result.error) {
      setLoading(false);
      toast.error(result.error);
      setLoginComplete(false);
    } else if (result.session) {
      if (result.session.user?.id) {
        try {
          await activateDatabase(result.session.user.id);
        } catch {
          setLoading(false);
          setLoginComplete(false);
          toast.error(t('auth.system_error'));
          return;
        }
        dispatch(setSession(result.session));
        Promise.all([
          dispatch(getFinanceOverviewThunk()),
          dispatch(getWalletsThunk(result.session.user.id)),
          dispatch(
            getTransactionsThunk({
              userId: result.session.user.id,
              page: 1,
              limit: 10,
            }),
          ),
        ]);
      } else {
        setLoading(false);
        setLoginComplete(false);
      }
    }
  }, [dispatch, t]);

  return (
    <Screen edges={['top', 'bottom']} backgroundColor="main">
      <Box flex={1} justifyContent="space-between" padding="xl">
        <Box alignItems="center" marginTop="xl">
          <Image
            source={require('@assets/logo/logo_money.png')}
            style={styles.mainLogo}
          />
          <Text variant="header" color="primary" marginBottom="s">
            FinTrackPro
          </Text>
          <Text variant="caption" color="secondaryText" textAlign="center">
            {t('common.caption_app')}
          </Text>
        </Box>

        <Box>
          {loading ? (
            <Box alignItems="center" justifyContent="center" height={60}>
              <LoadingWithLogo
                color={colors.primary}
                isComplete={loginComplete}
                onComplete={handleProgressComplete}
              />
            </Box>
          ) : (
            <AppButton
              onPress={handleLogin}
              haptic="impactLight"
              style={styles.googleBtn}
              containerProps={{
                backgroundColor: 'main',
                borderRadius: RADIUS.l,
                paddingVertical: 'm',
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 0.5,
                borderColor: 'secondaryText',
              }}
            >
              <Box flexDirection="row" alignItems="center">
                <AppIcon
                  name="google"
                  size={20}
                  color="#4285F4"
                  family="brands"
                />
                <Text variant="subheader" color="text" marginLeft="s">
                  {t('auth.continue_with_google')}
                </Text>
              </Box>
            </AppButton>
          )}
        </Box>

        <Text variant="label" textAlign="center" color="secondaryText">
          {t('auth.by_logging_in')} {'\n'}
          <Text color="primary">{t('auth.terms_and_conditions')}</Text>{' '}
          {t('auth.of_our_terms_and_conditions')}
        </Text>
      </Box>
    </Screen>
  );
}

const styles = StyleSheet.create({
  mainLogo: {
    width: 100,
    height: 100,
    marginBottom: 20,
  },
  googleBtn: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 5,
  },
});
