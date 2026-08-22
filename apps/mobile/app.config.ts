import type { ConfigContext, ExpoConfig } from 'expo/config'

export default ({ config }: ConfigContext): ExpoConfig => {
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID?.trim()
  const agentboardUrl = process.env.EXPO_PUBLIC_AGENTBOARD_URL?.trim()

  return {
    ...config,
    name: 'Agentboard',
    slug: 'agentboard-mobile',
    version: '0.1.0',
    orientation: 'default',
    icon: '../../public/icons/pwa-512x512.png',
    scheme: 'agentboard',
    userInterfaceStyle: 'automatic',
    ios: {
      supportsTablet: true,
      bundleIdentifier: 'app.agentboard.mobile',
    },
    android: {
      package: 'app.agentboard.mobile',
      permissions: ['POST_NOTIFICATIONS'],
      predictiveBackGestureEnabled: false,
    },
    plugins: [
      'expo-secure-store',
      'expo-notifications',
      [
        'expo-build-properties',
        {
          android: {
            usesCleartextTraffic: true,
          },
        },
      ],
    ],
    extra: {
      agentboardUrl,
      eas: projectId ? { projectId } : undefined,
    },
  }
}
