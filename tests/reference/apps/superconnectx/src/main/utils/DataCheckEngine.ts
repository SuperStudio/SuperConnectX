import { getNativeCodec } from './NativeCodec.ts'
import { setAccelerator } from '../../../../../../../apps/superconnectx/src/core/DataCheckEngine'
setAccelerator(() => getNativeCodec())
export * from '../../../../../../../apps/superconnectx/src/core/DataCheckEngine'
