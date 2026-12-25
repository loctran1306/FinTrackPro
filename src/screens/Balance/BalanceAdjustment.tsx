import AppBottomSheet, {
  AppBottomSheetRef,
} from '@/components/common/AppBottomSheet';
import AppHeader from '@/components/common/AppHeader';
import AppIcon from '@/components/common/AppIcon';
import AppScrollView from '@/components/common/AppScrollView';
import Screen from '@/components/common/Screen';
import CalculatorKeyboard from '@/components/keyboard/CalculatorKeyboard';
import {
  convertFromDbAmount,
  convertToDbAmount,
  formatVND,
} from '@/helpers/currency.helper';
import Wallet from '@/models/Wallet';
import {
  observeWallets,
  updateWallet as adjustWallet,
} from '@/services/watermelondb/wmWallet.service';
import { useAppSelector } from '@/store/hooks';
import { Theme } from '@/theme';
import { Box, Text } from '@/theme/components';
import { RADIUS, SPACING } from '@/theme/constant';
import { toast } from '@/utils/toast';
import { useTheme } from '@shopify/restyle';
import React, { useEffect, useRef, useState } from 'react';
import { TouchableOpacity } from 'react-native';
import { useTranslation } from 'react-i18next';
import { WALLET_TYPES } from '@/constants/wallet.const';

const BalanceAdjustmentScreen = () => {
  const { t } = useTranslation();
  const { colors } = useTheme<Theme>();
  const userId = useAppSelector(state => state.auth.session?.user.id);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  useEffect(() => {
    if (!userId) return;
    const subscription = observeWallets(userId).subscribe(rows =>
      setWallets([...rows]),
    );
    return () => subscription.unsubscribe();
  }, [userId]);
  const creditWallets = wallets.filter(w => w.walletType === 'credit');
  const paymentWallets = wallets.filter(
    w => w.walletType === 'cash' || w.walletType === 'bank',
  );
  const { hiddenCurrency } = useAppSelector(state => state.global);

  const [selectedWallet, setSelectedWallet] = useState<Wallet | null>(null);
  const [amountInput, setAmountInput] = useState(0);

  const calculatorSheetRef = useRef<AppBottomSheetRef>(null);

  const handleWalletPress = (wallet: Wallet) => {
    const displayBalance = Math.round(
      convertFromDbAmount(wallet.currentBalance),
    );
    setSelectedWallet(wallet);
    setAmountInput(displayBalance > 0 ? displayBalance : 0);
    calculatorSheetRef.current?.expand();
  };

  const handleCalculatorDone = async (result: number) => {
    if (!selectedWallet || !userId) return;
    try {
      if (!Number.isSafeInteger(result) || result < 0)
        throw new Error('Invalid VND');
      const dbAmount = convertToDbAmount(result);
      await adjustWallet(selectedWallet, { currentBalance: dbAmount });
      toast.success(t('finance.update_balance_success'));
      calculatorSheetRef.current?.close();
      setSelectedWallet(null);
    } catch {
      toast.error(t('finance.update_balance_error'));
    }
  };

  const getWalletIcon = (walletType: string) => {
    if (walletType === 'credit') return 'credit-card';
    if (walletType === 'bank') return 'id-card';
    return 'money-bill';
  };

  const renderWalletList = (title: string, wallets: Wallet[] | undefined) => {
    if (!wallets?.length) return null;
    return (
      <Box marginBottom="l">
        <Text
          variant="label"
          color="secondaryText"
          marginBottom="s"
          textTransform="uppercase"
        >
          {title}
        </Text>
        <Box gap="s">
          {wallets.map(wallet => (
            <TouchableOpacity
              key={wallet.id}
              activeOpacity={0.7}
              onPress={() => handleWalletPress(wallet)}
            >
              <Box
                flexDirection="row"
                alignItems="center"
                justifyContent="space-between"
                padding="m"
                borderRadius={RADIUS.xl}
                backgroundColor="card"
                style={{
                  borderWidth: 1,
                  borderColor: colors.card,
                }}
              >
                <Box flexDirection="row" alignItems="center" gap="m">
                  <Box
                    width={48}
                    height={48}
                    borderRadius={RADIUS.m}
                    alignItems="center"
                    justifyContent="center"
                    style={{ backgroundColor: colors.highlight }}
                  >
                    <AppIcon
                      name={getWalletIcon(wallet.walletType)}
                      size={24}
                      color={colors.primary}
                    />
                  </Box>
                  <Box>
                    <Text variant="subheader">{wallet.displayName}</Text>
                    <Text variant="caption" color="secondaryText">
                      {WALLET_TYPES[
                        wallet.walletType as keyof typeof WALLET_TYPES
                      ] || wallet.walletType}
                    </Text>
                  </Box>
                </Box>
                <Box alignItems="flex-end">
                  <Text variant="subheader">
                    {formatVND(wallet.currentBalance, hiddenCurrency)}
                  </Text>
                  <Text variant="caption" color="primary">
                    {t('common.tap_to_edit')}
                  </Text>
                </Box>
              </Box>
            </TouchableOpacity>
          ))}
        </Box>
      </Box>
    );
  };

  return (
    <Screen padding="none">
      <AppHeader title={t('finance.update_balance')} />
      <AppScrollView contentContainerStyle={{ padding: SPACING.m }}>
        <Box marginBottom="m">
          <Text variant="body" color="secondaryText">
            {t('finance.update_balance_description')}
          </Text>
        </Box>

        {renderWalletList(t('finance.payment_wallet'), paymentWallets)}
        {renderWalletList(t('finance.credit_wallet'), creditWallets)}

        {creditWallets.length + paymentWallets.length === 0 && (
          <Box padding="xl" alignItems="center" justifyContent="center">
            <AppIcon name="wallet" size={48} color={colors.secondaryText} />
            <Text
              variant="body"
              color="secondaryText"
              textAlign="center"
              marginTop="m"
            >
              {t('finance.no_wallet_to_update')}
            </Text>
          </Box>
        )}
      </AppScrollView>

      {/* Calculator Modal */}
      <AppBottomSheet
        hideIndicator
        ref={calculatorSheetRef}
        snapPoints={[380]}
        hideBackdrop
        onClose={() => setSelectedWallet(null)}
      >
        <Box paddingBottom="m">
          {selectedWallet && (
            <Box paddingHorizontal="m" paddingBottom="s" alignItems="center">
              <Text variant="caption" color="secondaryText">
                {t('finance.new_balance_for')}
              </Text>
              <Text variant="subheader">{selectedWallet.displayName}</Text>
            </Box>
          )}
          <CalculatorKeyboard
            key={selectedWallet?.id}
            onValueChange={setAmountInput}
            onDone={handleCalculatorDone}
            initialValue={amountInput}
          />
        </Box>
      </AppBottomSheet>
    </Screen>
  );
};

export default BalanceAdjustmentScreen;
