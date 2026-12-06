import AppButton from '@/components/button/AppButton';
import AppBottomSheet, {
  AppBottomSheetRef,
} from '@/components/common/AppBottomSheet';
import AppIcon from '@/components/common/AppIcon';
import { Theme } from '@/theme';
import { Box, Text } from '@/theme/components';
import { SPACING } from '@/theme/constant';
import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { useTheme } from '@shopify/restyle';
import React, { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, TouchableOpacity } from 'react-native';
import LoadingWithLogo from '../loading/LoadingWithLogo';

const QUICK_ACTIONS = [
  { labelKey: 'quickTransaction.sample_coffee' as const, icon: 'mug-saucer' },
  { labelKey: 'quickTransaction.sample_gas' as const, icon: 'car' },
  { labelKey: 'quickTransaction.sample_grocery' as const, icon: 'cart-shopping' },
  { labelKey: 'quickTransaction.sample_dinner' as const, icon: 'utensils' },
];

export interface QuickTransactionBottomSheetRef {
  expand: () => void;
  close: () => void;
}

interface Props {
  input: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  busy: boolean;
  checkingModel: boolean;
  modelAvailable: boolean;
  canSend: boolean;
  error: string | null;
}

const QuickTransactionBottomSheet = forwardRef<AppBottomSheetRef, Props>(
  (
    {
      input,
      onChangeText,
      onSubmit,
      onClose,
      busy,
      checkingModel,
      modelAvailable,
      canSend,
      error,
    },
    ref,
  ) => {
    const { colors } = useTheme<Theme>();
    const { t } = useTranslation();

    return (
      <AppBottomSheet
        ref={ref}
        onClose={onClose}
        snapPoints={['55%', '85%']}
        hideIndicator={false}
      >
        {/* Header */}
        <Box marginBottom="m">
          <Text variant="header" textAlign="center">
            {t('quickTransaction.heading')}
          </Text>
          <Text
            variant="caption"
            color="secondaryText"
            textAlign="center"
            marginTop="xs"
          >
            {t('quickTransaction.description')}
          </Text>
        </Box>

        {/* Icon */}
        <Box alignItems="center" marginBottom="l">
          <Box
            width={72}
            height={72}
            borderRadius={9999}
            backgroundColor="primary"
            opacity={0.15}
            alignItems="center"
            justifyContent="center"
          >
            <AppIcon name="pen-to-square" size={32} color="primary" />
          </Box>
        </Box>

        {/* Quick actions - scroll ngang */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{
            gap: SPACING.s,
            paddingBottom: SPACING.m,
            paddingHorizontal: SPACING.m,
          }}
          style={{ marginHorizontal: -SPACING.m }}
        >
          {QUICK_ACTIONS.map(({ labelKey, icon }) => {
            const label = t(labelKey);
            return (
              <TouchableOpacity
                key={labelKey}
                onPress={() => onChangeText(label)}
                disabled={busy}
                activeOpacity={0.7}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingHorizontal: SPACING.m,
                  paddingVertical: SPACING.s,
                  borderRadius: 9999,
                  backgroundColor: colors.primary + '20',
                  borderWidth: 1,
                  borderColor: colors.primary + '40',
                }}
              >
                <AppIcon name={icon} size={18} color="primary" />
                <Text variant="caption" fontFamily="semiBold" color="primary">
                  {label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Input */}
        <Box
          flexDirection="row"
          alignItems="center"
          paddingHorizontal="m"
          paddingVertical="s"
          borderRadius={9999}
          backgroundColor="card"
          borderWidth={1.5}
          style={{ borderColor: colors.card }}
          marginBottom="m"
        >
          <BottomSheetTextInput
            value={input}
            onChangeText={onChangeText}
            editable={!busy}
            maxLength={500}
            placeholder={t('quickTransaction.input_placeholder')}
            placeholderTextColor={colors.secondaryText}
            style={{
              flex: 1,
              paddingVertical: 10,
              paddingHorizontal: SPACING.s,
              fontSize: 15,
              color: colors.text,
            }}
            returnKeyType="done"
            onSubmitEditing={onSubmit}
          />
          <AppButton
            onPress={onSubmit}
            disabled={!canSend}
            backgroundColor="primary"
            shadow={false}
            style={{
              borderRadius: 9999,
              paddingVertical: SPACING.s,
            }}
          >
            <Box
              flexDirection="row"
              justifyContent="center"
              alignItems="center"
              gap="xs"
            >
              <AppIcon name="plus" size={14} color="white" />
            </Box>
          </AppButton>
        </Box>

        <Box alignItems="center" justifyContent="center" gap="s">
          {checkingModel ? (
            <ActivityIndicator color={colors.primary} />
          ) : !modelAvailable ? (
            <Text variant="caption" color="secondaryText">
              {t('quickTransaction.noModel')}
            </Text>
          ) : null}
          {error && (
            <Text variant="caption" color="danger" textAlign="center">
              {t(`quickTransaction.errors.${error}`, {
                defaultValue: t('quickTransaction.errors.generationFailed'),
              })}
            </Text>
          )}
          {busy && (
            <LoadingWithLogo isComplete={false} onComplete={() => undefined} />
          )}
        </Box>
      </AppBottomSheet>
    );
  },
);

QuickTransactionBottomSheet.displayName = 'QuickTransactionBottomSheet';

export default QuickTransactionBottomSheet;
