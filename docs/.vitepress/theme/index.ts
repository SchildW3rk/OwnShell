import { defineComponent, h, provide } from 'vue';
import { useData, type Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme-without-fonts';
import './custom.css';

export default {
  extends: DefaultTheme,
  Layout: defineComponent({
    setup() {
      const { isDark } = useData();
      provide('toggle-appearance', () => {
        // VueUse otherwise records "auto" when the explicit choice matches the OS.
        const key = 'vitepress-theme-appearance';
        const newValue = isDark.value ? 'light' : 'dark';
        try {
          localStorage.setItem(key, newValue);
          window.dispatchEvent(
            new StorageEvent('storage', { key, newValue, storageArea: localStorage })
          );
        } catch {
          isDark.value = newValue === 'dark';
        }
      });
      return () => h(DefaultTheme.Layout);
    },
  }),
} satisfies Theme;
