package app.agentboard.mobile

import java.net.URI

internal fun parseServerUrls(vararg rawValues: String): List<String> = rawValues
  .asSequence()
  .flatMap { it.split(',', ';', '\n').asSequence() }
  .mapNotNull(::normalizeServerUrl)
  .distinct()
  .take(MAX_CONFIGURED_SERVERS)
  .toList()

internal fun normalizeServerUrl(rawValue: String): String? {
  val raw = rawValue.trim()
  if (raw.isEmpty()) return null

  return try {
    val parsed = URI(raw)
    val scheme = parsed.scheme?.lowercase()
    if (scheme != "http" && scheme != "https") return null
    if (parsed.host.isNullOrBlank()) return null

    val normalizedPath = when (val path = parsed.rawPath.orEmpty()) {
      "", "/" -> ""
      else -> path.trimEnd('/')
    }
    URI(
      scheme,
      parsed.rawUserInfo,
      parsed.host,
      parsed.port,
      normalizedPath,
      null,
      null,
    ).toASCIIString()
  } catch (_: Exception) {
    null
  }
}

internal fun hasSameOrigin(candidate: String, serverUrl: String): Boolean {
  return try {
    val target = URI(candidate)
    val server = URI(serverUrl)
    if (target.scheme?.lowercase() in setOf("about", "data", "blob")) return true
    target.scheme.equals(server.scheme, ignoreCase = true) &&
      target.host.equals(server.host, ignoreCase = true) &&
      effectivePort(target) == effectivePort(server)
  } catch (_: Exception) {
    false
  }
}

private fun effectivePort(uri: URI): Int = when {
  uri.port >= 0 -> uri.port
  uri.scheme.equals("http", ignoreCase = true) -> 80
  uri.scheme.equals("https", ignoreCase = true) -> 443
  else -> -1
}

private const val MAX_CONFIGURED_SERVERS = 2
