import { Component, useEffect, type ReactNode } from 'react';
import { useProject } from '../lib/store';
import { Button, EmptyState, Toaster } from '../ui';
import { isMock } from './services';
import { Rail } from './shell/Rail';
import { FootageStep } from './steps/FootageStep';
import { FramesStep } from './steps/FramesStep';
import { SheetsStep } from './steps/SheetsStep';
import { ScanStep } from './steps/ScanStep';
import { TimelineStep } from './steps/TimelineStep';
import { ExportStep } from './steps/ExportStep';
import './app.css';

class StepBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error) {
      return (
        <EmptyState
          title="This step hit a snag"
          body={`${this.state.error.message}. Your project is saved. Reload to try again.`}
          action={<Button onClick={() => location.reload()}>Reload Mixy</Button>}
        />
      );
    }
    return this.props.children;
  }
}

const STEP_VIEWS = {
  footage: FootageStep,
  frames: FramesStep,
  sheets: SheetsStep,
  scan: ScanStep,
  timeline: TimelineStep,
  export: ExportStep,
};

export function App() {
  const ready = useProject((s) => s.ready);
  const bootError = useProject((s) => s.bootError);
  const step = useProject((s) => s.step);
  const projectId = useProject((s) => s.project?.id);

  useEffect(() => {
    void useProject.getState().boot();
  }, []);

  const View = STEP_VIEWS[step];
  return (
    <div className="app" data-ready={ready ? '1' : '0'}>
      <a className="skip" href="#main">
        Skip to step
      </a>
      <Rail />
      <main id="main" className="stage" tabIndex={-1}>
        {isMock && (
          <p className="mockbadge mono" title="Library modules are mocked (?mock=1)">
            mock data
          </p>
        )}
        {!ready ? (
          <div className="booting" aria-busy="true" />
        ) : bootError ? (
          <EmptyState
            title="Couldn’t open your projects"
            body={`${bootError}. Mixy stores projects in this browser. Check that site storage isn’t blocked, then reload.`}
            action={<Button onClick={() => location.reload()}>Reload Mixy</Button>}
          />
        ) : (
          <StepBoundary resetKey={`${projectId}:${step}`}>
            <View key={`${projectId}:${step}`} />
          </StepBoundary>
        )}
      </main>
      <Toaster />
    </div>
  );
}
