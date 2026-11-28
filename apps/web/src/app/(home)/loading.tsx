import { HomeView } from '#web/components/screens/home';

/**
 * Home while it loads: the screen's own skeleton.
 * @returns The loading Home.
 */
export default function Loading() {
  return (
    <HomeView
      home={{ state: 'loading' }}
      mine={undefined}
      mineCount={undefined}
      spend={{ today: '—' }}
      project={undefined}
      projects={[]}
      selected={undefined}
      viewer={false}
      waitingCount={0}
    />
  );
}
