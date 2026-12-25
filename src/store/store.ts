import {
  combineReducers,
  configureStore,
  type Middleware,
} from '@reduxjs/toolkit';
import { detachDatabase } from '@/models';
import global from './global/global.slice';
import auth, { clearSession, setSession } from './auth/auth.slice';
import wallet from './wallet/wallet.slice';
import transaction from './transaction/transaction.slice';
import category from './category/category.slice';

const reduce = combineReducers({ global, auth, wallet, transaction, category });
export type RootState = ReturnType<typeof reduce>;

// Ignore late finance thunk results from a session that has already ended.
const accountBoundary: Middleware<{}, RootState> = ({ getState }) => {
  const requests = new Set<string>();
  return next => action => {
    if (
      clearSession.match(action) ||
      (setSession.match(action) && !action.payload)
    ) {
      requests.clear();
      detachDatabase();
    } else if (
      setSession.match(action) &&
      action.payload?.user.id !== getState().auth.session?.user.id
    ) {
      requests.clear();
    }
    const { type, meta } = action as {
      type?: string;
      meta?: { requestId?: string; requestStatus?: string };
    };
    if (
      meta?.requestId &&
      /^(wallet|transaction|category)\//.test(type ?? '')
    ) {
      if (meta.requestStatus === 'pending') requests.add(meta.requestId);
      else if (!requests.delete(meta.requestId)) return action;
    }
    return next(action);
  };
};

export const store = configureStore({
  reducer: (state: RootState | undefined, action) => {
    const next = reduce(state, action);
    if (state?.auth.session?.user.id === next.auth.session?.user.id)
      return next;
    return {
      ...reduce(undefined, { type: 'account/reset' }),
      auth: next.auth,
      global: { ...next.global, isSyncEnabled: true },
    };
  },
  middleware: getDefault => getDefault().concat(accountBoundary),
});

export type AppDispatch = typeof store.dispatch;
