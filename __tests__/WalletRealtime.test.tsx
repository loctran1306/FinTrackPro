import React from 'react';
import { AppState } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import { useWalletsRealtime } from '../src/hooks/useWalletsRealtime';
import { supabase } from '../src/lib/supabase';
import { syncData } from '../src/services/sync/syncDataSupabase';

jest.mock('../src/store/hooks', () => ({
  useAppSelector: () => ({ isNetworkConnected: true }),
}));
jest.mock('../src/lib/supabase', () => ({
  supabase: {
    channel: jest.fn(),
    removeChannel: jest.fn().mockResolvedValue('ok'),
  },
}));
jest.mock('../src/services/sync/syncDataSupabase', () => ({
  syncData: jest.fn(),
}));

function Subscriber({ owner }: { owner: string }) {
  useWalletsRealtime(owner);
  return null;
}

test('switching users cancels old wallet events and delayed reconnects', async () => {
  jest.useFakeTimers();
  const events = jest
    .spyOn(AppState, 'addEventListener')
    .mockReturnValue({ remove: jest.fn() });
  const channel = () => ({
    on: jest.fn().mockReturnThis(),
    subscribe: jest.fn(),
  });
  const first = channel(),
    second = channel();
  (supabase.channel as jest.Mock)
    .mockReturnValueOnce(first)
    .mockReturnValueOnce(second);
  let tree!: renderer.ReactTestRenderer;
  try {
    await act(async () => {
      tree = renderer.create(<Subscriber owner="A" />);
    });
    jest.advanceTimersByTime(1500);
    first.subscribe.mock.calls[0][0]('CHANNEL_ERROR');
    events.mock.calls[0][1]('active');
    await act(async () => tree.update(<Subscriber owner="B" />));
    jest.advanceTimersByTime(10000);
    expect(supabase.removeChannel).toHaveBeenCalledWith(first);
    expect(supabase.channel).toHaveBeenCalledTimes(2);
    expect(supabase.channel).toHaveBeenLastCalledWith('wallets_realtime_B');
    first.on.mock.calls[0][2]();
    expect(syncData).not.toHaveBeenCalled();
    second.on.mock.calls[0][2]();
    expect(syncData).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => tree?.unmount());
    events.mockRestore();
    jest.useRealTimers();
  }
});
