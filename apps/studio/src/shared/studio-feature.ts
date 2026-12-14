import type { ComponentType } from 'react';
import type { BoundaryConfig } from './types';

export interface StudioFeatureProps {
  readonly config: BoundaryConfig;
  readonly onConfigChange: (config: BoundaryConfig) => void;
  readonly refreshEnvironment: () => Promise<void>;
}

export interface StudioFeatureDefinition {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly milestone: string;
  readonly dependencies: readonly string[];
  readonly Component: ComponentType<StudioFeatureProps>;
}
