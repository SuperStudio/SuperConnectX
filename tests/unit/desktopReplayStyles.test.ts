import { describe, expect, it, vi } from 'vitest'
import {
  checkGlass,
  colorAlpha,
  colorMean,
  colorRgb,
  compositeColor,
  glassAppearanceValid,
  glassStyleState,
  hasDangerTextContrast,
  isDangerRed,
  isDarkNeutralSurface,
  isLightNeutralSurface,
  isSelectedBlue,
  nativeSelectAppearanceValid,
  popupControlSurfaceValid,
  surfaceFacesConflict
} from '../../native/desktop/ui/replayGlass.js'
import {
  actionStyleSignature,
  bottomFieldSurfaceMatches,
  buttonSizeMatches
} from '../../native/desktop/ui/replayButtons.js'
import { settingKind } from '../../native/desktop/ui/replaySettings.js'
import {
  sessionInfoOverlapsScreen,
  switchLabelOverflow,
  switchLabelOverlapsKnob
} from '../../native/desktop/ui/replaySerial.js'

describe('毛玻璃透明度与模糊解析', () => {
  it('colorAlpha 解析 rgb、rgba、空格分隔与百分比透明度', () => {
    expect(colorAlpha('rgb(255, 255, 255)')).toBe(1)
    expect(colorAlpha('rgba(0, 0, 0, 0.4)')).toBe(0.4)
    expect(colorAlpha('rgb(255 255 255 / 0.25)')).toBe(0.25)
    expect(colorAlpha('rgba(0, 0, 0, 50%)')).toBe(0.5)
    expect(Number.isNaN(colorAlpha('rgba(0, 0, 0, 50)'))).toBe(false)
    expect(colorAlpha('#fff')).toBe(1)
  })

  it('glassStyleState 取模糊滤镜并优先使用标准属性', () => {
    expect(
      glassStyleState({
        backgroundColor: 'rgba(0, 0, 0, 0.4)',
        backdropFilter: '  BLUR(14px)   saturate(1.2) ',
        webkitBackdropFilter: 'blur(1px)'
      })
    ).toEqual({
      alpha: 0.4,
      blur: 'BLUR(14px)   saturate(1.2)',
      normalized: 'blur(14px) saturate(1.2)'
    })
    expect(
      glassStyleState({
        backgroundColor: 'rgba(255, 255, 255, 0.25)',
        webkitBackdropFilter: ' blur(4px) '
      })
    ).toEqual({
      alpha: 0.25,
      blur: 'blur(4px)',
      normalized: 'blur(4px)'
    })
    expect(glassStyleState({ backgroundColor: 'rgba(0, 0, 0, 0.4)' }).normalized).toBe('')
  })

  it('普通模式要求半透明且有模糊，降低透明度模式要求不透明且无模糊', () => {
    const normal = glassStyleState({
      backgroundColor: 'rgba(0, 0, 0, 0.4)',
      backdropFilter: 'blur(14px)'
    })
    const reduced = glassStyleState({
      backgroundColor: 'rgba(0, 0, 0, 1)',
      backdropFilter: 'none'
    })
    const transparent = glassStyleState({
      backgroundColor: 'rgba(0, 0, 0, 0)',
      backdropFilter: 'blur(14px)'
    })
    const opaque = glassStyleState({
      backgroundColor: 'rgb(0, 0, 0)',
      backdropFilter: 'blur(14px)'
    })
    expect(glassAppearanceValid(normal, false)).toBe(true)
    expect(glassAppearanceValid(normal, true)).toBe(false)
    expect(glassAppearanceValid(reduced, true)).toBe(true)
    expect(glassAppearanceValid(reduced, false)).toBe(false)
    expect(glassAppearanceValid(transparent, false)).toBe(false)
    expect(glassAppearanceValid(opaque, false)).toBe(false)
  })

  it('checkGlass 对不合法外观抛出原错误并返回规范化模糊值', () => {
    expect(
      checkGlass(
        { backgroundColor: 'rgba(0, 0, 0, 0.4)', backdropFilter: 'blur(14px)' },
        '.btn',
        false
      )
    ).toBe('blur(14px)')
    expect(
      checkGlass(
        {
          backgroundColor: 'rgb(255 255 255 / 50%)',
          backdropFilter: '  BLUR(14px)   saturate(1.2) '
        },
        '.btn',
        false
      )
    ).toBe('blur(14px) saturate(1.2)')
    expect(
      checkGlass({ backgroundColor: 'rgba(0, 0, 0, 1)', backdropFilter: 'none' }, '.btn', true)
    ).toBe('none')
    expect(() =>
      checkGlass({ backgroundColor: 'rgb(0, 0, 0)', backdropFilter: 'blur(14px)' }, '.btn', false)
    ).toThrow('操作按钮未使用统一的毛玻璃外观 .btn rgb(0, 0, 0) / blur(14px)')
    expect(() =>
      checkGlass({ backgroundColor: 'rgba(0, 0, 0, 0.4)', backdropFilter: 'none' }, '.btn', true)
    ).toThrow('操作按钮未使用统一的毛玻璃外观 .btn rgba(0, 0, 0, 0.4) / none')
    expect(() =>
      checkGlass(
        { backgroundColor: 'rgba(0, 0, 0, 0)', backdropFilter: 'blur(14px)' },
        '.btn',
        false
      )
    ).toThrow('操作按钮未使用统一的毛玻璃外观 .btn rgba(0, 0, 0, 0) / blur(14px)')
  })
})

describe('特征颜色与主题表面判断', () => {
  it('colorRgb 取前三通道并拒绝无法解析的颜色', () => {
    expect(colorRgb('rgb(255, 128, 0)')).toEqual([255, 128, 0])
    expect(colorRgb('rgba(1 2 3 / 0.5)')).toEqual([1, 2, 3])
    expect(colorRgb('rgb(1, 2, 3, 4)')).toEqual([1, 2, 3])
    expect(() => colorRgb('rgb(1, 2)')).toThrow('无法解析颜色 rgb(1, 2)')
    expect(() => colorRgb('rgb(1, 2, nope)')).toThrow('无法解析颜色 rgb(1, 2, nope)')
    expect(() => colorRgb('#ffffff')).toThrow('无法解析颜色 #ffffff')
    expect(() => colorRgb('rgb(1, 2, 3%)')).toThrow('无法解析颜色 rgb(1, 2, 3%)')
  })

  it('选中态蓝色阈值要求蓝通道比红通道至少多 81', () => {
    expect(isSelectedBlue('rgb(0, 0, 80)')).toBe(false)
    expect(isSelectedBlue('rgb(0, 0, 81)')).toBe(true)
    expect(isSelectedBlue('rgb(10, 0, 90)')).toBe(false)
    expect(isSelectedBlue('rgb(10, 0, 91)')).toBe(true)
    expect(() => isSelectedBlue('rgb(0, 0)')).toThrow('无法解析颜色 rgb(0, 0)')
  })

  it('危险红色阈值要求红通道比蓝通道至少多 81', () => {
    expect(isDangerRed('rgb(80, 0, 0)')).toBe(false)
    expect(isDangerRed('rgb(81, 0, 0)')).toBe(true)
    expect(isDangerRed('rgb(90, 0, 10)')).toBe(false)
    expect(isDangerRed('rgb(91, 0, 10)')).toBe(true)
    expect(() => isDangerRed('rgb(nope, 0, 0)')).toThrow('无法解析颜色 rgb(nope, 0, 0)')
  })

  it('危险文字对比度要求最暗通道不低于 200', () => {
    expect(hasDangerTextContrast('rgb(200, 200, 200)')).toBe(true)
    expect(hasDangerTextContrast('rgb(199, 255, 255)')).toBe(false)
    expect(hasDangerTextContrast('rgb(255, 200, 199)')).toBe(false)
    expect(hasDangerTextContrast('rgb(255, 255, 255)')).toBe(true)
    expect(() => hasDangerTextContrast('bad')).toThrow('无法解析颜色 bad')
  })

  it('深色与浅色中性表面按均值边界划分', () => {
    expect(colorMean('rgb(0, 0, 0)')).toBe(0)
    expect(colorMean('rgb(10, 20, 30)')).toBe(20)
    expect(colorMean('rgb(150, 150, 150)')).toBe(150)
    expect(isDarkNeutralSurface('rgb(150, 150, 150)')).toBe(false)
    expect(isDarkNeutralSurface('rgb(149, 150, 150)')).toBe(true)
    expect(isLightNeutralSurface('rgb(190, 190, 190)')).toBe(false)
    expect(isLightNeutralSurface('rgb(191, 190, 190)')).toBe(true)
    expect(isLightNeutralSurface('rgb(255, 255, 255)')).toBe(true)
    expect(() => isDarkNeutralSurface('rgb(1, 2)')).toThrow('无法解析颜色 rgb(1, 2)')
  })

  it('surfaceFacesConflict 只在两张表面都存在且相同时成立', () => {
    expect(surfaceFacesConflict('rgba(0, 0, 0, 0.4)', 'rgba(0, 0, 0, 0.4)')).toBe(true)
    expect(surfaceFacesConflict('rgba(0, 0, 0, 0.4)', 'rgba(0, 0, 0, 0.2)')).toBe(false)
    expect(surfaceFacesConflict('', '')).toBe(false)
    expect(surfaceFacesConflict('rgba(0, 0, 0, 0.4)', '')).toBe(false)
    expect(surfaceFacesConflict(undefined, 'rgba(0, 0, 0, 0.4)')).toBe(false)
  })

  it('compositeColor 把半透明前景叠到弹层底色上并正确处理不透明颜色', () => {
    expect(compositeColor('rgba(255, 255, 255, 0.07)', 'rgba(48, 49, 53, 0.94)')).toBe(
      'rgb(62, 63, 67)'
    )
    expect(compositeColor('rgba(0, 0, 0, 0.04)', 'rgb(249, 249, 250)')).toBe('rgb(239, 239, 240)')
    expect(compositeColor('rgba(85, 86, 90, 0.72)', 'rgb(48, 49, 53)')).toBe('rgb(75, 76, 80)')
    expect(compositeColor('rgb(10, 20, 30)', 'rgb(255, 255, 255)')).toBe('rgb(10, 20, 30)')
    expect(() => compositeColor('rgba(0, 0, 0, 0.2)', 'bad')).toThrow('无法解析颜色 bad')
  })

  it('popupControlSurfaceValid 要求薄玻璃控件只比弹层表面略亮或略暗', () => {
    const darkSurface = 'rgba(48, 49, 53, 0.94)'
    const lightSurface = 'rgb(249, 249, 250)'
    expect(popupControlSurfaceValid('rgba(255, 255, 255, 0.07)', darkSurface, 'dark')).toBe(true)
    expect(popupControlSurfaceValid('rgba(85, 86, 90, 0.72)', darkSurface, 'dark')).toBe(false)
    expect(popupControlSurfaceValid('rgba(0, 0, 0, 0.04)', darkSurface, 'dark')).toBe(false)
    expect(popupControlSurfaceValid('rgba(255, 255, 255, 0.15)', darkSurface, 'dark')).toBe(false)
    expect(popupControlSurfaceValid('rgba(0, 0, 0, 0.04)', lightSurface, 'light')).toBe(true)
    expect(popupControlSurfaceValid('rgba(247, 247, 248, 0.76)', lightSurface, 'light')).toBe(true)
    expect(popupControlSurfaceValid('rgba(0, 0, 0, 0.15)', lightSurface, 'light')).toBe(false)
    expect(popupControlSurfaceValid('rgba(255, 255, 255, 0.15)', lightSurface, 'light')).toBe(false)
    expect(() => popupControlSurfaceValid('bad', lightSurface, 'light')).toThrow('无法解析颜色 bad')
  })

  it('原生下拉框外观仅在 appearance:none 且带渐变箭头时通过', () => {
    expect(
      nativeSelectAppearanceValid({
        appearance: 'none',
        backgroundImage: 'linear-gradient(45deg, transparent 50%, black 50%)'
      })
    ).toBe(true)
    expect(
      nativeSelectAppearanceValid({
        webkitAppearance: 'none',
        backgroundImage: 'linear-gradient(45deg, transparent 50%, black 50%)'
      })
    ).toBe(true)
    expect(
      nativeSelectAppearanceValid({
        appearance: '',
        webkitAppearance: 'none',
        backgroundImage: 'linear-gradient(45deg, transparent 50%, black 50%)'
      })
    ).toBe(true)
    expect(
      nativeSelectAppearanceValid({ appearance: 'auto', backgroundImage: 'linear-gradient(black)' })
    ).toBe(false)
    expect(nativeSelectAppearanceValid({ appearance: 'none', backgroundImage: 'none' })).toBe(false)
    expect(
      nativeSelectAppearanceValid({
        appearance: 'auto',
        webkitAppearance: 'none',
        backgroundImage: 'linear-gradient(black)'
      })
    ).toBe(false)
  })
})

describe('按钮与设置控件样式比较', () => {
  it('buttonSizeMatches 要求 28px 高、6px 圆角、1px 描边', () => {
    expect(buttonSizeMatches({ height: '28px', borderRadius: '6px', borderTopWidth: '1px' })).toBe(
      true
    )
    expect(buttonSizeMatches({ height: '27px', borderRadius: '6px', borderTopWidth: '1px' })).toBe(
      false
    )
    expect(buttonSizeMatches({ height: '28px', borderRadius: '5px', borderTopWidth: '1px' })).toBe(
      false
    )
    expect(buttonSizeMatches({ height: '28px', borderRadius: '6px', borderTopWidth: '0px' })).toBe(
      false
    )
  })

  it('actionStyleSignature 拼接决定按钮外观一致性的四个计算值', () => {
    expect(
      actionStyleSignature({
        backgroundColor: 'rgba(0, 0, 0, 0.4)',
        borderTopColor: 'rgb(1, 2, 3)',
        color: 'rgb(4, 5, 6)',
        fontSize: '13px'
      })
    ).toBe('rgba(0, 0, 0, 0.4)/rgb(1, 2, 3)/rgb(4, 5, 6)/13px')
  })

  it('bottomFieldSurfaceMatches 对比圆角、描边与底色', () => {
    const baseline = { borderTopColor: 'rgb(1, 2, 3)', backgroundColor: 'rgba(0, 0, 0, 0.4)' }
    const style = {
      borderRadius: '6px',
      borderTopWidth: '1px',
      borderTopColor: 'rgb(1, 2, 3)',
      backgroundColor: 'rgba(0, 0, 0, 0.4)'
    }
    expect(bottomFieldSurfaceMatches(style, baseline)).toBe(true)
    expect(bottomFieldSurfaceMatches({ ...style, borderRadius: '5px' }, baseline)).toBe(false)
    expect(bottomFieldSurfaceMatches({ ...style, borderTopWidth: '2px' }, baseline)).toBe(false)
    expect(bottomFieldSurfaceMatches({ ...style, borderTopColor: 'rgb(0, 0, 0)' }, baseline)).toBe(
      false
    )
    expect(bottomFieldSurfaceMatches({ ...style, backgroundColor: 'rgb(0, 0, 0)' }, baseline)).toBe(
      false
    )
  })

  it('settingKind 区分静态语义与动态选中控件', () => {
    const unused = vi.fn(() => {
      throw new Error('静态控件不应读取选中回调')
    })
    expect(settingKind({ kind: 'neutral', selected: unused }, {})).toBe('neutral')
    expect(settingKind({ kind: 'danger', selected: unused }, {})).toBe('danger')
    expect(unused).not.toHaveBeenCalled()
    const selected = vi.fn((el: { checked: boolean }) => el.checked)
    const dynamic = { kind: 'dynamic', selected }
    expect(settingKind(dynamic, { checked: true })).toBe('selected')
    expect(settingKind(dynamic, { checked: false })).toBe('neutral')
    expect(selected).toHaveBeenNthCalledWith(1, { checked: true })
    expect(selected).toHaveBeenNthCalledWith(2, { checked: false })
  })
})

describe('串口布局边界判断', () => {
  it('switchLabelOverflow 允许 1px 取整误差', () => {
    expect(switchLabelOverflow({ scrollWidth: 100, clientWidth: 100 })).toBe(false)
    expect(switchLabelOverflow({ scrollWidth: 101, clientWidth: 100 })).toBe(false)
    expect(switchLabelOverflow({ scrollWidth: 102, clientWidth: 100 })).toBe(true)
    expect(switchLabelOverflow({ scrollWidth: 0, clientWidth: 0 })).toBe(false)
  })

  it('switchLabelOverlapsKnob 只在实际相交超过 1px 时判遮挡', () => {
    expect(switchLabelOverlapsKnob({ left: 10, right: 30 }, { left: 20, right: 40 })).toBe(true)
    expect(switchLabelOverlapsKnob({ left: 39, right: 50 }, { left: 20, right: 40 })).toBe(false)
    expect(switchLabelOverlapsKnob({ left: 10, right: 21 }, { left: 20, right: 40 })).toBe(false)
    expect(switchLabelOverlapsKnob({ left: 40, right: 60 }, { left: 20, right: 40 })).toBe(false)
    expect(switchLabelOverlapsKnob({ left: 38.9, right: 50 }, { left: 20, right: 40 })).toBe(true)
    expect(switchLabelOverlapsKnob({ left: 39.5, right: 50 }, { left: 20, right: 40 })).toBe(false)
  })

  it('sessionInfoOverlapsScreen 预留 1px 边界以免遮挡终端', () => {
    expect(sessionInfoOverlapsScreen(99, 100)).toBe(false)
    expect(sessionInfoOverlapsScreen(98.9, 100)).toBe(true)
    expect(sessionInfoOverlapsScreen(99.1, 100)).toBe(false)
    expect(sessionInfoOverlapsScreen(100, 100)).toBe(false)
  })
})
