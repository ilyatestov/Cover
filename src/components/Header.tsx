import { useState } from 'react';
import { Menu, Moon, Sun, Upload, X } from 'lucide-react';
import type { TopNavSection, WorkspaceTab } from '../types/cover';
import type { StudioTheme } from '../utils/storage';

interface HeaderProps {
  activeTab: WorkspaceTab;
  onSelectSection: (section: TopNavSection) => void;
  onTriggerUpload: () => void;
  theme?: StudioTheme;
  onToggleTheme?: () => void;
}

const NAV_ITEMS: Array<{ id: TopNavSection; label: string }> = [
  { id: 'dashboard', label: 'Главная' },
  { id: 'studio', label: 'Студия' },
  { id: 'library', label: 'Медиатека' },
  { id: 'rules', label: 'Правила' },
];

function resolveActiveSection(tab: WorkspaceTab): TopNavSection {
  if (tab === 'dashboard' || tab === 'library' || tab === 'rules') return tab;
  return 'studio';
}

export function Header({
  activeTab,
  onSelectSection,
  onTriggerUpload,
  theme = 'light',
  onToggleTheme,
}: HeaderProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const activeSection = resolveActiveSection(activeTab);

  const handleSelect = (section: TopNavSection) => {
    onSelectSection(section);
    setMobileOpen(false);
  };

  return (
    <header className="sticky top-0 z-30 bg-[#FFFFFF] border-b border-[#DFE3E8]">
      <div className="max-w-[1440px] mx-auto h-14 px-4 sm:px-6 flex items-center justify-between gap-8">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => handleSelect('dashboard')}
          className="font-[Manrope] text-[19px] font-extrabold tracking-[-0.04em] text-[#0F1419] whitespace-nowrap shrink-0 cursor-pointer hover:opacity-75"
        >
          SLEEVE
        </button>

        {/* Zone 2: 4 concise single-line text navigation links */}
        <nav
          aria-label="Разделы студии"
          className="hidden md:flex items-center gap-7"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleSelect(item.id)}
                className={`relative py-4 text-[14px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'text-[#0F1419]'
                    : 'text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-[#0F1419]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Theme toggle + primary upload action */}
        <div className="flex items-center gap-2 shrink-0">
          {onToggleTheme && (
            <button
              type="button"
              data-testid="theme-toggle-btn"
              onClick={onToggleTheme}
              aria-label={
                theme === 'dark'
                  ? 'Включить светлую тему'
                  : 'Включить тёмную тему студии'
              }
              title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема студии'}
              className="inline-flex items-center justify-center w-9 h-9 text-[#536471] hover:text-[#0F1419] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md cursor-pointer shrink-0"
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-2 h-9 px-4 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Загрузить</span>
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Закрыть меню' : 'Открыть меню'}
            aria-expanded={mobileOpen}
            className="md:hidden inline-flex items-center justify-center w-10 h-10 text-[#0F1419] hover:bg-[#EFF1F4] rounded-md cursor-pointer"
          >
            {mobileOpen ? (
              <X className="w-5 h-5" aria-hidden="true" />
            ) : (
              <Menu className="w-5 h-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav
          aria-label="Мобильное меню"
          className="md:hidden border-t border-[#DFE3E8] bg-[#FFFFFF] px-4 py-2 flex flex-col"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleSelect(item.id)}
                className={`w-full text-left py-2.5 px-2 text-[14px] font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'text-[#0F1419] bg-[#EFF1F4]'
                    : 'text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
}
