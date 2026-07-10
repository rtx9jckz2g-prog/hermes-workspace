import { createFileRoute } from '@tanstack/react-router'
import { usePageTitle } from '@/hooks/use-page-title'
import { FleetScreen } from '@/screens/fleet/fleet-screen'

export const Route = createFileRoute('/fleet')({
  ssr: false,
  component: function FleetRoute() {
    usePageTitle('AI Fleet Office')
    return <FleetScreen />
  },
})
