import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { StatusBar } from 'expo-status-bar'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'

const SERVER_URL_KEY = 'agentboard.server-url'

type Copy = {
  server: string
  prompt: string
  placeholder: string
  connect: string
  change: string
  retry: string
  invalid: string
  loadFailed: string
}
const COPY: Record<'en' | 'zh-CN', Copy> = {
  en: {
    server: 'Agentboard server',
    prompt: 'Enter the Agentboard address reachable from this device.',
    placeholder: 'http://100.x.x.x:4040',
    connect: 'Connect',
    change: 'Change server',
    retry: 'Retry',
    invalid: 'Enter a valid http:// or https:// address.',
    loadFailed: 'Unable to load Agentboard. Check the address and network.',
  },
  'zh-CN': {
    server: 'Agentboard 服务器',
    prompt: '输入此设备能够访问的 Agentboard 地址。',
    placeholder: 'http://100.x.x.x:4040',
    connect: '连接',
    change: '切换服务器',
    retry: '重试',
    invalid: '请输入有效的 http:// 或 https:// 地址。',
    loadFailed: '无法加载 Agentboard，请检查地址和网络。',
  },
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
})

function normalizeServerUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    url.pathname = url.pathname.replace(/\/$/, '') || '/'
    url.search = ''
    url.hash = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

async function prepareNotifications() {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('agent-completions', {
      name: 'Agent completions',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
      vibrationPattern: [0, 180, 120, 180],
    })
  }
  const current = await Notifications.getPermissionsAsync()
  if (!current.granted) await Notifications.requestPermissionsAsync()
}

export default function App() {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase()
  const copy = COPY[locale.startsWith('zh') ? 'zh-CN' : 'en']
  const configuredUrl = Constants.expoConfig?.extra?.agentboardUrl
  const [draftUrl, setDraftUrl] = useState(typeof configuredUrl === 'string' ? configuredUrl : '')
  const [serverUrl, setServerUrl] = useState<string | null>(null)
  const [hydrating, setHydrating] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [webKey, setWebKey] = useState(0)
  const webViewRef = useRef<WebView>(null)

  useEffect(() => {
    void prepareNotifications()
    void SecureStore.getItemAsync(SERVER_URL_KEY)
      .then((stored) => {
        const initial = normalizeServerUrl(stored || draftUrl)
        if (initial) {
          setDraftUrl(initial)
          setServerUrl(initial)
        }
      })
      .finally(() => setHydrating(false))
  }, [])

  const allowedOrigin = useMemo(() => {
    if (!serverUrl) return null
    return new URL(serverUrl).origin
  }, [serverUrl])

  const connect = useCallback(() => {
    const normalized = normalizeServerUrl(draftUrl)
    if (!normalized) {
      Alert.alert(copy.server, copy.invalid)
      return
    }
    void SecureStore.setItemAsync(SERVER_URL_KEY, normalized)
    setDraftUrl(normalized)
    setLoadError(false)
    setServerUrl(normalized)
  }, [copy.invalid, copy.server, draftUrl])

  const handleWebMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const message = JSON.parse(event.nativeEvent.data) as {
        type?: string
        payload?: { sessionId?: string; title?: string; body?: string }
      }
      if (message.type !== 'agentboard:completion') return
      const title = message.payload?.title?.trim().slice(0, 120)
      const body = message.payload?.body?.trim().slice(0, 500)
      if (!title || !body) return
      void Notifications.scheduleNotificationAsync({
        content: {
          title,
          body,
          data: { sessionId: message.payload?.sessionId },
          sound: 'default',
        },
        trigger: Platform.OS === 'android'
          ? { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1, channelId: 'agent-completions' }
          : null,
      })
    } catch {
      // Ignore messages that are not part of the small Agentboard native bridge.
    }
  }, [])

  if (hydrating) {
    return (
      <SafeAreaView style={styles.centered}>
        <StatusBar style="light" />
        <ActivityIndicator color="#60a5fa" />
      </SafeAreaView>
    )
  }

  if (!serverUrl) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar style="light" />
        <KeyboardAvoidingView
          style={styles.setup}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Text style={styles.title}>{copy.server}</Text>
          <Text style={styles.description}>{copy.prompt}</Text>
          <TextInput
            value={draftUrl}
            onChangeText={setDraftUrl}
            onSubmitEditing={connect}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            placeholder={copy.placeholder}
            placeholderTextColor="#64748b"
            style={styles.input}
          />
          <Pressable onPress={connect} style={styles.primaryButton}>
            <Text style={styles.primaryButtonText}>{copy.connect}</Text>
          </Pressable>
        </KeyboardAvoidingView>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="light" />
      <View style={styles.toolbar}>
        <Text numberOfLines={1} style={styles.serverLabel}>{serverUrl}</Text>
        <Pressable onPress={() => setServerUrl(null)} hitSlop={8}>
          <Text style={styles.changeButton}>{copy.change}</Text>
        </Pressable>
      </View>
      {loadError ? (
        <View style={styles.centered}>
          <Text style={styles.errorText}>{copy.loadFailed}</Text>
          <Pressable
            onPress={() => {
              setLoadError(false)
              setWebKey((value) => value + 1)
            }}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>{copy.retry}</Text>
          </Pressable>
        </View>
      ) : (
        <WebView
          key={webKey}
          ref={webViewRef}
          source={{ uri: serverUrl }}
          onMessage={handleWebMessage}
          onError={() => setLoadError(true)}
          onHttpError={(event) => {
            if (event.nativeEvent.statusCode >= 500) setLoadError(true)
          }}
          onShouldStartLoadWithRequest={(request) => {
            try {
              const protocol = new URL(request.url).protocol
              if (protocol === 'about:' || protocol === 'data:' || protocol === 'blob:') return true
              return new URL(request.url).origin === allowedOrigin
            } catch {
              return false
            }
          }}
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          domStorageEnabled
          javaScriptEnabled
          pullToRefreshEnabled
          setSupportMultipleWindows={false}
          style={styles.webView}
        />
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#0f172a' },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    padding: 24,
    backgroundColor: '#0f172a',
  },
  setup: { flex: 1, justifyContent: 'center', padding: 24, gap: 14 },
  title: { color: '#f8fafc', fontSize: 24, fontWeight: '700' },
  description: { color: '#94a3b8', fontSize: 14, lineHeight: 21 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#111827',
    color: '#f8fafc',
    paddingHorizontal: 14,
    fontSize: 15,
  },
  primaryButton: {
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2563eb',
    paddingHorizontal: 20,
  },
  primaryButtonText: { color: '#ffffff', fontSize: 15, fontWeight: '600' },
  toolbar: {
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#334155',
  },
  serverLabel: { flex: 1, color: '#94a3b8', fontSize: 11 },
  changeButton: { color: '#60a5fa', fontSize: 12, fontWeight: '600' },
  errorText: { color: '#fca5a5', textAlign: 'center', lineHeight: 21 },
  webView: { flex: 1, backgroundColor: '#0f172a' },
})
