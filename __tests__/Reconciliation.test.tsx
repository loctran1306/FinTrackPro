import React from 'react';
import { Alert } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import ReconciliationScreen from '../src/screens/Profile/Reconciliation';
import {
  loadConflicts,
  resolveConflict,
} from '../src/services/sync/reconciliation';

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: React.EffectCallback) =>
    require('react').useEffect(effect, [effect]),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'vi' } }),
}));
jest.mock('../src/store/hooks', () => ({
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({
      auth: { session: { user: { id: 'A' } } },
      global: { isSyncEnabled: true },
    }),
}));
jest.mock('../src/services/sync/reconciliation', () => ({
  loadConflicts: jest.fn(),
  resolveConflict: jest.fn(),
}));
jest.mock('../src/utils/toast', () => ({
  toast: { warning: jest.fn(), error: jest.fn() },
}));
jest.mock('../src/components/common/AppHeader', () => 'Header');
jest.mock('../src/components/common/Screen', () => 'Screen');
jest.mock('../src/components/button/AppButton', () => 'Button');
jest.mock('../src/theme/components', () => ({ Text: 'Label', Box: 'Box' }));

test('review requires distinct wallets and explicit confirmation before discarding a draft', async () => {
  const draft = {
    id: 'review',
    kind: 'transaction',
    draft: { type: 'transfer', amount: 15, note: 'Offline' },
  };
  const wallets = [
    { id: '1', name: 'Cash' },
    { id: '2', name: 'Bank' },
  ];
  (loadConflicts as jest.Mock)
    .mockResolvedValueOnce({ rows: [draft], wallets })
    .mockResolvedValue({ rows: [], wallets });
  (resolveConflict as jest.Mock).mockResolvedValue(true);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  let tree!: renderer.ReactTestRenderer;
  try {
    await act(async () => {
      tree = renderer.create(<ReconciliationScreen />);
    });
    const button = (label: string) =>
      tree.root.findByProps({ children: label }).parent!;
    const choose = (name: string, position: number) =>
      tree.root.findAll(
        node =>
          Array.isArray(node.props.children) &&
          node.props.children.includes(name),
      )[position].parent!;
    expect(button('reconciliation.post').props.disabled).toBe(true);
    button('reconciliation.discard').props.onPress();
    expect(alert.mock.calls[0][2]?.[0].style).toBe('cancel');
    expect(resolveConflict).not.toHaveBeenCalled();
    await act(async () => {
      choose('Cash', 0).props.onPress();
      choose('Cash', 1).props.onPress();
    });
    expect(button('reconciliation.post').props.disabled).toBe(true);
    await act(async () => {
      choose('Bank', 1).props.onPress();
    });
    expect(button('reconciliation.post').props.disabled).toBe(false);
    await act(async () => {
      await button('reconciliation.post').props.onPress();
    });
    expect(resolveConflict).toHaveBeenCalledWith('A', draft, {
      action: 'post',
      source: '1',
      destination: '2',
    });
    expect(JSON.stringify(tree.toJSON())).toContain('reconciliation.empty');
  } finally {
    await act(async () => tree?.unmount());
    jest.restoreAllMocks();
  }
});
