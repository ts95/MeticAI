import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getServerUrl } from '@/lib/config'

/** The grinder dial setting used for one shot; empty shows the last one used for the profile. */
export function ShotGrind({ date, filename }: { date: string; filename: string }) {
  const { t } = useTranslation()
  const [value, setValue] = useState('')
  const [saved, setSaved] = useState('')
  const [previous, setPrevious] = useState<number | null>(null)

  const call = async (init?: RequestInit) => {
    const url = `${await getServerUrl()}/api/shots/${encodeURIComponent(date)}/${encodeURIComponent(filename)}/grind`
    const response = await fetch(url, init)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return (await response.json()) as { grind: number | null; previous_grind: number | null }
  }

  useEffect(() => {
    let cancelled = false
    call()
      .then((data) => {
        if (cancelled) return
        const text = data.grind === null ? '' : String(data.grind)
        setValue(text)
        setSaved(text)
        setPrevious(data.previous_grind)
      })
      .catch((error) => console.error('Failed to load grind setting:', error))
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- call only depends on the shot
  }, [date, filename])

  const save = async () => {
    const text = value.trim().replace(',', '.')
    if (text === saved) return
    if (text && !/^\d+(\.\d+)?$/.test(text)) {
      toast.error(t('shotAnnotation.grindInvalid'))
      setValue(saved)
      return
    }
    try {
      await call({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grind: text ? Number(text) : null }),
      })
      setValue(text)
      setSaved(text)
      toast.success(t('shotAnnotation.saved'))
    } catch (error) {
      console.error('Failed to save grind setting:', error)
      toast.error(t('shotAnnotation.grindSaveFailed'))
    }
  }

  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="shot-grind" className="text-sm font-medium text-muted-foreground">
        {t('shotAnnotation.grind')}
      </Label>
      <Input
        id="shot-grind"
        inputMode="decimal"
        className="w-24 h-9"
        value={value}
        placeholder={previous === null ? '' : String(previous)}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
      />
      {!value && previous !== null && (
        <span className="text-xs text-muted-foreground">{t('shotAnnotation.grindPrevious')}</span>
      )}
    </div>
  )
}
