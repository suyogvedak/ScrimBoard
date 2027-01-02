import { cloudRuntime } from '../server/cloud/runtime.ts'
import { createVercelHandler } from '../server/cloud/vercelAdapter.ts'
let runtime: ReturnType<typeof cloudRuntime> | undefined
const origin = () => process.env.SCRIM_ORIGIN?.trim() || ((process.env.VERCEL_ENV === 'production' ? process.env.VERCEL_PROJECT_PRODUCTION_URL : undefined) || process.env.VERCEL_URL ? 'https://' + ((process.env.VERCEL_ENV === 'production' ? process.env.VERCEL_PROJECT_PRODUCTION_URL : undefined) || process.env.VERCEL_URL) : '')
export default createVercelHandler(() => {
    runtime ??= cloudRuntime(origin()).catch(error => { runtime = undefined; throw error })
    return runtime
}, origin)
