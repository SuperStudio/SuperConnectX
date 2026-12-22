import { describe, expect, it } from 'vitest'
import { cloneJson, isRecord } from '../../apps/superconnectx/src/shared/json'

describe('shared/json', () => {
  it('只接受非 null 且非数组的对象', () => {
    expect(isRecord({})).toBe(true)
    expect(isRecord({ key: 'value' })).toBe(true)
    expect(isRecord(Object.create(null))).toBe(true)
    expect(isRecord(null)).toBe(false)
    expect(isRecord(undefined)).toBe(false)
    expect(isRecord([])).toBe(false)
    expect(isRecord('text')).toBe(false)
    expect(isRecord(1)).toBe(false)
    expect(isRecord(() => {})).toBe(false)
  })

  it('cloneJson 深拷贝对象和数组且彼此独立', () => {
    const source = { nested: { list: [1, { flag: true }] } }
    const copied = cloneJson(source)
    expect(copied).toEqual(source)
    expect(copied).not.toBe(source)
    expect(copied.nested).not.toBe(source.nested)
    expect(copied.nested.list).not.toBe(source.nested.list)
    copied.nested.list[1] = { flag: false }
    expect(source.nested.list[1]).toEqual({ flag: true })

    const list = [{ value: 1 }, [2, 3]]
    const listCopy = cloneJson(list)
    expect(listCopy).toEqual(list)
    expect(listCopy).not.toBe(list)
    expect(listCopy[0]).not.toBe(list[0])
    expect(listCopy[1]).not.toBe(list[1])
  })
})
