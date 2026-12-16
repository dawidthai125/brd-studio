// Etap projektu: bit, nagranie, miks, master. Wspólne dla listy projektów i Studia.
import { MAIN_TRACK, type Asset, type Project } from './api'

export const STAGES = ['Bit', 'Nagraj', 'Miks', 'Master']
export const mixDoneKey = (id: string) => `brd-mix-${id}-done`
export function stagesDone(p: Pick<Project, 'id' | 'beat_asset_id' | 'catalog_beat_id'>, assets: Asset[]): boolean[] {
  const own = assets.filter((a) => a.project_id === p.id)
  const take = own.some((a) => a.kind === 'take' && String(a.meta.track ?? MAIN_TRACK) === MAIN_TRACK)
  const master = own.some((a) => a.kind === 'master')
  return [!!(p.beat_asset_id || p.catalog_beat_id), take, master || localStorage.getItem(mixDoneKey(p.id)) === '1', master]
}
// Lista projektów: gotowy master = projekt skończony, także gdy nagrania są tylko na innym telefonie.
export const stagesForList = (done: boolean[]) => (done[3] ? done.map(() => true) : done)
export const stageClass = (done: boolean[], i: number) => (done[i] ? 'done' : i === done.findIndex((d) => !d) ? 'now' : '')
