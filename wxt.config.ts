import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ mode }) => {
    const isTest = mode === 'test';
    const hostPermissions = [
      'https://zeta-ai.io/*',
      'https://frame.pingpong.ai/*',
      'https://generativelanguage.googleapis.com/*',
    ];
    if (isTest) {
      hostPermissions.push('http://127.0.0.1/*', 'http://localhost/*');
    }

    return {
      name: 'Zeta Mission',
      short_name: 'Zeta Mission',
      description:
        '제타(Zeta) 채팅방에서 대화를 이어 갈 미션 3개를 제안하고 달성 순간을 기념 카드로 남깁니다.',
      version: '0.1.0',
      permissions: ['storage'],
      host_permissions: hostPermissions,
      options_ui: {
        page: 'options.html',
        open_in_tab: true,
      },
      action: {
        default_title: 'Zeta Mission',
      },
    };
  },
  vite: () => ({
    build: {
      sourcemap: false,
    },
  }),
});
