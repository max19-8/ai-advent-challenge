// Allow HTTP only in the local build paired with adb reverse.
const { withAndroidManifest } = require('expo/config-plugins')
module.exports = ({config}) => {
  if (process.env.ANDROID_VERSION_CODE) {
    config.android.versionCode = Number(process.env.ANDROID_VERSION_CODE) + 1
  }
  if (process.env.EXPO_PUBLIC_API_URL?.startsWith('https://')) {
    const preview = process.env.GITHUB_EVENT_NAME === 'pull_request'
    config.android.package += preview ? '.preview' : '.cloud'
    config.name += preview ? ' Preview' : ' Cloud'
    return config
  }
  if (process.env.EXPO_PUBLIC_API_URL !== 'http://127.0.0.1:3100') return config
  return withAndroidManifest(config, mod => {
    mod.modResults.manifest.application[0].$['android:usesCleartextTraffic']='true'
    return mod
  })
}
