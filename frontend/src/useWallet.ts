import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { Wallet } from './model';

export function useWallet() {
  return useQuery({
    queryKey: ['wallet'],
    queryFn: async () => (await api<{ wallet: Wallet }>('/wallet')).wallet,
    refetchInterval: 20000,
  });
}
