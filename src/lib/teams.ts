import { useState, useEffect } from 'react';
import { db } from './firebase';
import { 
  collection, 
  onSnapshot, 
  doc, 
  setDoc, 
  updateDoc, 
  deleteDoc, 
  getDocs,
  query,
  orderBy 
} from 'firebase/firestore';
import { Team, DEFAULT_TEAMS, Employee, Promoter } from '../types';

export const TEAM_COLOR_MAP: Record<string, { bg: string; text: string; border: string; badge: string; ring: string }> = {
  indigo: {
    bg: 'bg-indigo-50',
    text: 'text-indigo-700',
    border: 'border-indigo-200',
    badge: 'bg-indigo-600 text-white',
    ring: 'focus:ring-indigo-500',
  },
  amber: {
    bg: 'bg-amber-50',
    text: 'text-amber-700',
    border: 'border-amber-200',
    badge: 'bg-amber-500 text-white',
    ring: 'focus:ring-amber-500',
  },
  emerald: {
    bg: 'bg-emerald-50',
    text: 'text-emerald-700',
    border: 'border-emerald-200',
    badge: 'bg-emerald-600 text-white',
    ring: 'focus:ring-emerald-500',
  },
  blue: {
    bg: 'bg-blue-50',
    text: 'text-blue-700',
    border: 'border-blue-200',
    badge: 'bg-blue-600 text-white',
    ring: 'focus:ring-blue-500',
  },
  purple: {
    bg: 'bg-purple-50',
    text: 'text-purple-700',
    border: 'border-purple-200',
    badge: 'bg-purple-600 text-white',
    ring: 'focus:ring-purple-500',
  },
  rose: {
    bg: 'bg-rose-50',
    text: 'text-rose-700',
    border: 'border-rose-200',
    badge: 'bg-rose-600 text-white',
    ring: 'focus:ring-rose-500',
  },
  teal: {
    bg: 'bg-teal-50',
    text: 'text-teal-700',
    border: 'border-teal-200',
    badge: 'bg-teal-600 text-white',
    ring: 'focus:ring-teal-500',
  },
  orange: {
    bg: 'bg-orange-50',
    text: 'text-orange-700',
    border: 'border-orange-200',
    badge: 'bg-orange-500 text-white',
    ring: 'focus:ring-orange-500',
  },
};

export function getTeamColorStyle(colorName?: string) {
  const key = (typeof colorName === 'string' && colorName ? colorName : 'indigo').toLowerCase();
  return TEAM_COLOR_MAP[key] || TEAM_COLOR_MAP['indigo'];
}

/**
 * Normaliza identificadores de equipe para tratar aliases conhecidos.
 * 'start' e 'start-credito' representam a mesma equipe ('start-credito').
 */
export function normalizeTeamId(teamId?: string | null): string {
  if (!teamId || typeof teamId !== 'string') return 'flash';
  const clean = teamId.trim().toLowerCase();
  if (clean === 'start' || clean === 'start-credito' || clean === 'start_credito' || clean === 'startcredito') {
    return 'start-credito';
  }
  return clean;
}

/**
 * Compara se duas equipes são equivalentes, respeitando 'all' e aliases como start/start-credito
 */
export function isSameTeam(teamA?: string | null, teamB?: string | null): boolean {
  if (!teamA || !teamB) return false;
  if (teamA === 'all' || teamB === 'all') return true;
  return normalizeTeamId(teamA) === normalizeTeamId(teamB);
}

export function getTeamDisplay(teamId: string | undefined, teamsList: Team[]) {
  const normId = normalizeTeamId(teamId);

  if (!teamId || normId === 'flash') {
    const flash = teamsList.find(t => t.id === 'flash');
    return {
      id: 'flash',
      name: flash?.name || 'Time Flash',
      icon: flash?.icon || '⚡',
      color: flash?.color || 'indigo',
    };
  }
  if (normId === 'rapidao') {
    const rap = teamsList.find(t => t.id === 'rapidao');
    return {
      id: 'rapidao',
      name: rap?.name || 'Time Rapidão',
      icon: rap?.icon || '🚀',
      color: rap?.color || 'amber',
    };
  }
  if (normId === 'start-credito') {
    const start = teamsList.find(t => normalizeTeamId(t.id) === 'start-credito');
    return {
      id: 'start-credito',
      name: start?.name || 'Time Start Crédito',
      icon: start?.icon || '🌟',
      color: start?.color || 'emerald',
    };
  }
  if (teamId === 'both') {
    return {
      id: 'both',
      name: 'Ambas as Equipes (50/50)',
      icon: '⚡🚀',
      color: 'purple',
    };
  }

  const found = teamsList.find(t => normalizeTeamId(t.id) === normId);
  if (found) {
    return {
      id: found.id,
      name: found.name,
      icon: found.icon || '👥',
      color: found.color || 'blue',
    };
  }

  return {
    id: teamId,
    name: teamId,
    icon: '👥',
    color: 'indigo',
  };
}

// Shared singleton store for teams so multiple components don't duplicate Firestore listeners or write storms
let sharedTeams: Team[] = DEFAULT_TEAMS;
let sharedLoading = true;
const teamSubscribers = new Set<(state: { teams: Team[]; loading: boolean }) => void>();
let activeTeamStoreCleanup: (() => void) | null = null;
const knownTeamIds = new Set<string>(['flash', 'rapidao', 'start-credito', 'both']);

function notifyTeamSubscribers() {
  const snapshot = { teams: sharedTeams, loading: sharedLoading };
  teamSubscribers.forEach(cb => cb(snapshot));
}

function startSharedTeamsStore() {
  if (activeTeamStoreCleanup) return;

  const teamsCol = collection(db, 'teams');
  const unsubTeams = onSnapshot(teamsCol, (snapshot) => {
    const listWithoutLegacyStart: Team[] = snapshot.docs
      .filter(d => d.id !== 'start')
      .map(d => {
        knownTeamIds.add(normalizeTeamId(d.id));
        return {
          id: d.id,
          ...d.data(),
          name: d.id === 'start-credito' ? 'Time Start Crédito' : d.data().name,
          icon: d.id === 'start-credito' ? (d.data().icon || '🌟') : d.data().icon,
        } as Team;
      });

    const hasFlash = listWithoutLegacyStart.some(t => t.id === 'flash');
    const hasRapidao = listWithoutLegacyStart.some(t => t.id === 'rapidao');
    const hasStartCredito = listWithoutLegacyStart.some(t => normalizeTeamId(t.id) === 'start-credito');
    const merged: Team[] = [...listWithoutLegacyStart];

    if (!hasFlash) {
      merged.unshift(DEFAULT_TEAMS[0]);
    }
    if (!hasRapidao) {
      const flashIdx = merged.findIndex(t => t.id === 'flash');
      merged.splice(flashIdx + 1, 0, DEFAULT_TEAMS[1]);
    }
    if (!hasStartCredito && DEFAULT_TEAMS[2]) {
      merged.push(DEFAULT_TEAMS[2]);
    }

    const customIds = new Set(merged.map(m => normalizeTeamId(m.id)));
    const extra = sharedTeams.filter(p => !customIds.has(normalizeTeamId(p.id)) && p.id !== 'both');
    sharedTeams = [...merged, ...extra];
    sharedLoading = false;
    notifyTeamSubscribers();
  }, (err) => {
    console.error('Erro ao escutar equipes:', err);
    sharedTeams = DEFAULT_TEAMS;
    sharedLoading = false;
    notifyTeamSubscribers();
  });

  const ensureDiscoveredTeam = (teamId: unknown, teamName?: unknown) => {
    if (!teamId || typeof teamId !== 'string') return;
    const norm = normalizeTeamId(teamId);
    if (!norm || knownTeamIds.has(norm)) return;

    knownTeamIds.add(norm);
    const teamSlug = teamId.trim().toLowerCase();
    const rawName = typeof teamName === 'string' && teamName.trim()
      ? teamName.trim()
      : teamSlug.charAt(0).toUpperCase() + teamSlug.slice(1);
    const displayName = rawName.toLowerCase().startsWith('time ') ? rawName : `Time ${rawName}`;

    setDoc(doc(db, 'teams', teamSlug), {
      id: teamSlug,
      name: displayName,
      icon: '🚀',
      color: 'emerald',
      isDefault: false,
      createdAt: new Date().toISOString()
    }, { merge: true }).catch(() => {});
  };

  const unsubEmployees = onSnapshot(collection(db, 'employees'), (snapshot) => {
    snapshot.docs.forEach(d => {
      const data = d.data();
      ensureDiscoveredTeam(data.team, data.teamName);
    });
  }, () => {});

  const unsubPromoters = onSnapshot(collection(db, 'promoters'), (snapshot) => {
    snapshot.docs.forEach(d => {
      const data = d.data();
      ensureDiscoveredTeam(data.team);
    });
  }, () => {});

  activeTeamStoreCleanup = () => {
    unsubTeams();
    unsubEmployees();
    unsubPromoters();
    activeTeamStoreCleanup = null;
  };
}

// Hook to subscribe to teams in Firestore with default fallback and auto-discovery
export function useTeams() {
  const [state, setState] = useState<{ teams: Team[]; loading: boolean }>({
    teams: sharedTeams,
    loading: sharedLoading,
  });

  useEffect(() => {
    const listener = (next: { teams: Team[]; loading: boolean }) => {
      setState(next);
    };
    teamSubscribers.add(listener);
    startSharedTeamsStore();
    setState({ teams: sharedTeams, loading: sharedLoading });

    return () => {
      teamSubscribers.delete(listener);
      if (teamSubscribers.size === 0 && activeTeamStoreCleanup) {
        activeTeamStoreCleanup();
      }
    };
  }, []);

  return state;
}

// Function to create a new team in Firestore
export async function createTeamInFirestore(name: string, icon: string = '👥', color: string = 'indigo'): Promise<Team> {
  const cleanName = name.trim();
  if (!cleanName) {
    throw new Error('O nome da equipe é obrigatório.');
  }

  // Generate a URL/ID safe slug
  const baseSlug = cleanName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const id = baseSlug || `team-${Date.now()}`;

  const newTeam: Team = {
    id,
    name: cleanName,
    icon: icon || '👥',
    color: color || 'indigo',
    isDefault: false,
    createdAt: new Date().toISOString(),
  };

  await setDoc(doc(db, 'teams', id), newTeam, { merge: true });
  return newTeam;
}

// Function to transfer an employee to another team
export async function transferEmployeeTeam(employeeId: string, targetTeamId: string) {
  if (!employeeId) throw new Error('ID do funcionário não informado');
  if (!targetTeamId) throw new Error('Selecione a equipe de destino');

  const employeeRef = doc(db, 'employees', employeeId);
  await updateDoc(employeeRef, {
    team: targetTeamId,
    updatedAt: new Date().toISOString(),
  });
}

// Function to delete a custom team
export async function deleteTeamFromFirestore(teamId: string) {
  if (teamId === 'flash' || teamId === 'rapidao' || teamId === 'start-credito') {
    throw new Error('Não é permitido excluir as equipes principais do sistema (Time Flash, Time Rapidão e Time Start Crédito).');
  }
  await deleteDoc(doc(db, 'teams', teamId));
}

// Helper to remove any legacy 'start' doc from Firestore if found
export async function cleanupEmptyLegacyTeams() {
  try {
    const startDocRef = doc(db, 'teams', 'start');
    await deleteDoc(startDocRef);
  } catch (e) {
    console.warn('Limpeza de equipe legada start:', e);
  }
}

export const deleteCustomTeam = deleteTeamFromFirestore;
