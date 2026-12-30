import { ORG_ROLES, ORG_ROLE_SCOPE, normalizeOrgRole } from './shared';

/**
 * Pure hierarchy rules for the "My team" drill-down. The caller passes only employees the viewer
 * may see, so nothing computed here can reach outside the viewer's data scope.
 */
export type HierarchyPerson = {
  id: string;
  name: string;
  orgRole: string;
  branchId: string;
  managerId?: string;
  supervisorId?: string;
  scopeStateId?: string;
  scopeCityId?: string;
};

export type HierarchyBranch = { id: string; name: string; code: string; cityId: string };
export type HierarchyCity = { id: string; name: string; stateId: string };

export type HierarchyLevel = { people: HierarchyPerson[]; branches: HierarchyBranch[] };

const scopeOf = (person: HierarchyPerson) => {
  const role = normalizeOrgRole(person.orgRole);
  return role ? ORG_ROLE_SCOPE[role] : 'SELF';
};

/** 0 is the top of the hierarchy. Unknown roles sort last. */
export function rankOf(orgRole: string): number {
  const index = (ORG_ROLES as readonly string[]).indexOf(orgRole);
  return index === -1 ? ORG_ROLES.length : index;
}

/** Heads above branch level only use a branch as their home base. */
export const isBranchStaff = (person: HierarchyPerson) =>
  !['ALL', 'STATE', 'CITY'].includes(scopeOf(person));

export const byRank = (a: HierarchyPerson, b: HierarchyPerson) =>
  rankOf(a.orgRole) - rankOf(b.orgRole) || a.name.localeCompare(b.name);

export class TeamHierarchy {
  readonly people: HierarchyPerson[];
  readonly byId: Map<string, HierarchyPerson>;
  readonly branchById: Map<string, HierarchyBranch>;
  readonly cityById: Map<string, HierarchyCity>;
  private readonly reports = new Map<string, HierarchyPerson[]>();
  private readonly cache = new Map<string, HierarchyPerson[]>();

  constructor(
    people: HierarchyPerson[],
    readonly branches: HierarchyBranch[],
    cities: HierarchyCity[],
  ) {
    this.people = [...people].sort(byRank);
    this.byId = new Map(this.people.map((row) => [row.id, row]));
    this.branchById = new Map(branches.map((row) => [row.id, row]));
    this.cityById = new Map(cities.map((row) => [row.id, row]));
    for (const row of this.people) {
      for (const boss of new Set([row.supervisorId, row.managerId])) {
        if (!boss || boss === row.id) continue;
        const list = this.reports.get(boss) ?? [];
        list.push(row);
        this.reports.set(boss, list);
      }
    }
  }

  cityOfBranch(branchId: string) {
    return this.branchById.get(branchId)?.cityId;
  }

  stateOfBranch(branchId: string) {
    const cityId = this.cityOfBranch(branchId);
    return cityId ? this.cityById.get(cityId)?.stateId : undefined;
  }

  /** The city / state a person covers: explicit override first, then their branch. */
  cityOf(person: HierarchyPerson) {
    return person.scopeCityId || this.cityOfBranch(person.branchId);
  }

  stateOf(person: HierarchyPerson) {
    if (person.scopeStateId) return person.scopeStateId;
    const cityId = this.cityOf(person);
    return cityId ? this.cityById.get(cityId)?.stateId : undefined;
  }

  private covers(boss: HierarchyPerson, row: HierarchyPerson): boolean {
    switch (scopeOf(boss)) {
      case 'ALL':
        return true;
      case 'STATE': {
        const state = this.stateOf(boss);
        return Boolean(state) && this.stateOf(row) === state;
      }
      case 'CITY': {
        const city = this.cityOf(boss);
        return Boolean(city) && this.cityOf(row) === city;
      }
      case 'BRANCH':
        return row.branchId === boss.branchId;
      default:
        return false;
    }
  }

  /** Everyone below this person at any depth. Only lower ranks count, so cycles are impossible. */
  under(person: HierarchyPerson): HierarchyPerson[] {
    const cached = this.cache.get(person.id);
    if (cached) return cached;
    const rank = rankOf(person.orgRole);
    const found = new Set<string>();
    if (scopeOf(person) !== 'SELF') {
      for (const row of this.people) {
        if (rankOf(row.orgRole) > rank && this.covers(person, row)) found.add(row.id);
      }
      const queue = [person];
      while (queue.length) {
        const boss = queue.pop()!;
        for (const row of this.reports.get(boss.id) ?? []) {
          if (rankOf(row.orgRole) <= rankOf(boss.orgRole)) continue;
          found.add(row.id);
          queue.push(row);
        }
      }
    }
    const result = this.people.filter((row) => found.has(row.id));
    this.cache.set(person.id, result);
    return result;
  }

  /** Branch Manager, Sales Managers and Acquisition Managers of one branch. */
  inBranch(branchId: string, among: HierarchyPerson[] = this.people): HierarchyPerson[] {
    return among.filter((row) => row.branchId === branchId && isBranchStaff(row));
  }

  /** Branches that have staff among `among`, plus any `extra` branch ids. */
  branchesOf(among: HierarchyPerson[], extra: Iterable<string> = []): HierarchyBranch[] {
    const ids = new Set(extra);
    for (const row of among) if (isBranchStaff(row)) ids.add(row.branchId);
    return this.branches
      .filter((branch) => ids.has(branch.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * The next level inside a group: every person not already covered by someone else in the group.
   * Above branch level, leftover branch staff are grouped into their branches, so a missing
   * Regional or Area Head never hides the people below.
   */
  nextLevel(group: HierarchyPerson[], groupByBranch: boolean, extraBranches: Iterable<string> = []): HierarchyLevel {
    const covered = new Set<string>();
    for (const row of group) for (const sub of this.under(row)) covered.add(sub.id);
    const top = group.filter((row) => !covered.has(row.id));
    if (!groupByBranch) return { people: top, branches: [] };
    const people = top.filter((row) => !isBranchStaff(row) || !this.branchById.has(row.branchId));
    const heads = people.filter((row) => !isBranchStaff(row));
    const extra = [...extraBranches].filter(
      (branchId) => !heads.some((head) => this.covers(head, { id: '', name: '', orgRole: '', branchId })),
    );
    return { people, branches: this.branchesOf(top, extra) };
  }

  /** Inside a branch: its Branch Managers followed by the level directly under them. */
  branchLevel(group: HierarchyPerson[]): HierarchyPerson[] {
    const top = this.nextLevel(group, false).people;
    const heads = top.filter((row) => scopeOf(row) === 'BRANCH');
    if (heads.length === 0) return top;
    const rest = group.filter((row) => !heads.includes(row));
    return [...heads, ...this.nextLevel(rest, false).people];
  }

  groupsByBranch(person: HierarchyPerson | null) {
    return !person || !isBranchStaff(person);
  }

  /** Bosses of a person from the top down, limited to the visible people. */
  ancestors(person: HierarchyPerson): HierarchyPerson[] {
    const chain: HierarchyPerson[] = [];
    let current = person;
    for (;;) {
      const boss = this.bossOf(current);
      if (!boss) break;
      chain.unshift(boss);
      current = boss;
    }
    return chain;
  }

  /** The nearest person above: explicit supervisor or manager first, then by area covered. */
  bossOf(person: HierarchyPerson): HierarchyPerson | undefined {
    for (const id of [person.supervisorId, person.managerId]) {
      const boss = id ? this.byId.get(id) : undefined;
      if (boss && rankOf(boss.orgRole) < rankOf(person.orgRole) && scopeOf(boss) !== 'SELF') return boss;
    }
    let best: HierarchyPerson | undefined;
    for (const row of this.people) {
      if (rankOf(row.orgRole) >= rankOf(person.orgRole)) break;
      if (this.covers(row, person)) best = row;
    }
    return best;
  }
}
