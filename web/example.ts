// 示例桌 /example 的数据：npm run build 用 scripts/example-fixture.ts（game/ 的真实结算代码）算好写进 example.json，这里只读
import type { SeatEntry, TableState } from '../game/index.ts';
import raw from './example.json' with { type: 'json' };

export interface ExampleData {
  table: string;
  name: string;
  tz: string;
  created: number;
  today: string;
  me: string;
  seats: SeatEntry[];
  moved: string[];
  report: TableState;
  goldKey: string;
  final: TableState;
}

export const EXAMPLE = raw as unknown as ExampleData;
