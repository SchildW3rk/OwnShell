import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { i18n } from '../i18n';
import {
  parseSavedViews,
  savedViewsSettingKey,
  type SavedView,
  type SavedViewSection,
} from '../components/sidebar/savedViews';

export function useSavedViews(section: SavedViewSection) {
  const queryClient = useQueryClient();
  const queryKey = ['saved-views', section] as const;

  const { data: views = [] } = useQuery({
    queryKey,
    queryFn: async () =>
      parseSavedViews(await window.electronAPI.settings.get(savedViewsSettingKey(section))),
    staleTime: Infinity,
  });

  const save = useMutation({
    mutationFn: async (next: SavedView[]) => {
      await window.electronAPI.settings.set(savedViewsSettingKey(section), JSON.stringify(next));
      return next;
    },
    onSuccess: (next) => queryClient.setQueryData(queryKey, next),
    onError: () => toast.error(i18n.t('sidebar.views.saveFailed')),
  });

  return { views, setViews: save.mutateAsync };
}
