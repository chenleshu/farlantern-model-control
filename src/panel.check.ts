import { defineCheck, hostError } from 'orca/testing'
import { demoDashboard } from './fixture'

const data = JSON.parse(JSON.stringify(demoDashboard()))
const requests = { 'fleet.snapshot': () => data }
export default defineCheck({
  blank: {},
  overview: { requests, persisted: { plugin: { 'fleet.language': 'zh', 'fleet.view': 'local' } } },
  detail: { requests, persisted: { plugin: { 'fleet.language': 'en', 'fleet.view': 'local', 'fleet.selected': 'demo-studio' } } },
  cloud: { requests, persisted: { plugin: { 'fleet.language': 'zh', 'fleet.view': 'cloud' } } },
  combined: { requests, persisted: { plugin: { 'fleet.language': 'en', 'fleet.view': 'combined' } } },
  dark: { requests, theme: 'dark', persisted: { plugin: { 'fleet.language': 'en', 'fleet.view': 'combined' } } },
  stale: { requests, persisted: { plugin: { 'fleet.language': 'zh', 'fleet.view': 'local', 'fleet.selected': 'demo-stale' } } },
  error: { results: { 'plugin.request': hostError('timeout') } },
})
