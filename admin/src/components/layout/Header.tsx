import { useEffect, useState } from 'react'
import { useNavigate, useMatches } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Button, Dropdown, Tooltip } from '@heroui/react'
import { getCurrentUser } from '../../api/auth'
import { useAuthStore } from '../../store/auth'
import { useConfigStore } from '../../store/config'
import { flattenNavLeaves, findNavLabel } from '../../config/nav'
import {
  MenuIcon,
  MaximizeIcon, MoonIcon, SunIcon,
  SettingsIcon, UserIcon, LogOutIcon,
} from '../icons'

interface HeaderProps { onToggleSidebar: () => void }

export function Header({ onToggleSidebar }: HeaderProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const matches = useMatches()
  const currentPath = matches[matches.length - 1]?.pathname ?? '/'
  const [fullscreen, setFullscreen] = useState(false)
  const config = useConfigStore()
  const logout = useAuthStore((s) => s.logout)

  const { data: user } = useQuery({
    queryKey: ['currentUser'],
    queryFn: getCurrentUser,
  })

  /** 面包屑标题：产品导航配置优先（走 i18n 翻译），未命中回退到路径段 */
  const crumbKey = flattenNavLeaves().find((l) => l.path === currentPath)?.key
  const crumbTitle = crumbKey
    ? t(`nav.${crumbKey}`, findNavLabel(currentPath) ?? '')
    : (currentPath.split('/').pop() ?? '')

  const handleLogout = () => logout()
  const handleAction = (key: string | number) => {
    if (key === 'logout') handleLogout()
    else if (key === 'profile') navigate({ to: '/profile' })
    else if (key === 'settings') navigate({ to: '/settings' })
  }

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {})
      setFullscreen(true)
    } else { document.exitFullscreen().catch(() => {}); setFullscreen(false) }
  }

  useEffect(() => {
    if (config.theme === 'dark') document.documentElement.classList.add('dark')
    else if (config.theme === 'light') document.documentElement.classList.remove('dark')
    else document.documentElement.classList.toggle('dark', window.matchMedia('(prefers-color-scheme: dark)').matches)
  }, [config.theme])

  const darkMode = config.theme === 'dark' || (config.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const toggleTheme = () => useConfigStore.getState().updateConfig({ theme: darkMode ? 'light' : 'dark' })

  const breadcrumbs = [{ path: '/', title: t('nav.home') }]
  if (currentPath !== '/') breadcrumbs.push({
    path: currentPath,
    title: crumbTitle,
  })

  return (
    <div className="dash-header award-header">
      <div className="dash-header-inner">
        {/* 左侧 */}
        <div className="dash-header-left">
          <Tooltip><Tooltip.Trigger>
            <Button variant="ghost" size="sm" isIconOnly onPress={onToggleSidebar}>
              <MenuIcon size={16} />
            </Button>
          </Tooltip.Trigger><Tooltip.Content>{t('header.toggleSidebar')}</Tooltip.Content></Tooltip>

          {/* 面包屑根节点用品牌名，首页本身不再重复成「首页 / 首页」 */}
          <div className="dash-crumb">
            <span className="dash-crumb-sep">南岭禅寺</span>
            {currentPath !== '/' && currentPath !== '/home' && (
              <>
                <span className="dash-crumb-divider">/</span>
                <span className="dash-crumb-cur">{crumbTitle}</span>
              </>
            )}
          </div>
        </div>

        {/* 右侧 */}
        <div className="dash-header-right">
          <Tooltip><Tooltip.Trigger>
            <button className="dash-ibtn" onClick={toggleFullscreen}><MaximizeIcon size={15} /></button>
          </Tooltip.Trigger><Tooltip.Content>{fullscreen ? t('header.exitFullscreen') : t('header.fullscreen')}</Tooltip.Content></Tooltip>

          <Tooltip><Tooltip.Trigger>
            <button className="dash-ibtn" onClick={toggleTheme}>{darkMode ? <SunIcon size={15} /> : <MoonIcon size={15} />}</button>
          </Tooltip.Trigger><Tooltip.Content>{t('header.toggleTheme')}</Tooltip.Content></Tooltip>

          <Tooltip><Tooltip.Trigger>
            <button className="dash-ibtn" onClick={() => navigate({ to: '/settings' })}><SettingsIcon size={15} /></button>
          </Tooltip.Trigger><Tooltip.Content>{t('header.settings')}</Tooltip.Content></Tooltip>

          <Dropdown>
            <Dropdown.Trigger className="dash-ubadge">
              <div className="dash-uav">{user?.nickname?.[0] ?? 'U'}</div>
              <span className="dash-uname">{user?.nickname ?? t('common.user')}</span>
            </Dropdown.Trigger>
            <Dropdown.Popover placement="bottom end">
              <Dropdown.Menu onAction={handleAction}>
                <Dropdown.Item id="profile"><span className="flex items-center gap-2"><UserIcon size={15} /> {t('header.profile')}</span></Dropdown.Item>
                <Dropdown.Item id="settings"><span className="flex items-center gap-2"><SettingsIcon size={15} /> {t('header.settings')}</span></Dropdown.Item>
                <Dropdown.Item id="logout"><span className="flex items-center gap-2 text-[#ef4444]"><LogOutIcon size={15} /> {t('header.logout')}</span></Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        </div>
      </div>
    </div>
  )
}
