import type {ComponentProps} from 'react'

// shadcn/ui Button, native button variant (MIT, shadcn/ui).
export function Button({className='',...props}:ComponentProps<'button'>) {
  return <button data-slot="button" className={'inline-flex items-center justify-center rounded-full bg-[#174939] px-6 py-3 text-white font-medium hover:bg-[#206851] focus-visible:outline-2 disabled:opacity-50 '+className} {...props}/>
}
