/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  Users, 
  CalendarDays, 
  Wallet, 
  Plus, 
  LogOut, 
  Search,
  LayoutDashboard,
  CheckCircle2,
  XCircle,
  Clock,
  Menu,
  X,
  FileBarChart,
  Briefcase,
  UserCog,
  Target,
  Settings,
  Eye,
  EyeOff,
  Layers
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  onAuthStateChanged, 
  signInWithPopup, 
  googleProvider, 
  auth, 
  db,
  signOut,
  firebaseConfig
} from '@/src/lib/firebase';
import { 
  collection, 
  query, 
  onSnapshot, 
  addDoc, 
  updateDoc, 
  doc, 
  serverTimestamp,
  orderBy,
  where,
  getDocs
} from 'firebase/firestore';
import { Promoter, Attendance, Advance, OperationType, AppUser, Team } from './types';
import { handleFirestoreError, formatDate, formatCurrency } from './lib/utils';
import { AdminSecurity } from './lib/security';
import { useTeams, getTeamDisplay, getTeamColorStyle, isSameTeam, normalizeTeamId } from './lib/teams';

// Components
import PromoterCard from './components/PromoterCard';
import PromoterModal from './components/PromoterModal';
import { TeamModal } from './components/TeamModal';
import AttendanceTracker from './components/AttendanceTracker';
import LeadManager from './components/LeadManager';
import AdvanceManager from './components/AdvanceManager';
import PaymentReport from './components/PaymentReport';
import GoogleSheetsSync from './components/GoogleSheetsSync';
import { EmployeeManager } from './components/EmployeeManager';
import { LocalDataMigrator } from './components/LocalDataMigrator';
import UserManager from './components/UserManager';
import SettingsManager from './components/SettingsManager';

const SESSION_STORAGE_KEY = 'rapidaocred_session';
const ACTIVE_TAB_STORAGE_KEY = 'rapidaocred_active_tab';
const SELECTED_TEAM_STORAGE_KEY = 'rapidaocred_selected_team';
const WINDOW_NAME_SESSION_PREFIX = '__RAPIDAO_SESSION__:';

type AppTab = 'dashboard' | 'promoters' | 'attendance' | 'leads' | 'advances' | 'reports' | 'employees' | 'users' | 'settings';
type AppRole = 'admin' | 'supervisor' | 'viewer';

interface StoredSessionPayload {
  user: any;
  role: AppRole;
  loginMethod?: 'google' | 'credentials';
}

const VALID_TABS = new Set<AppTab>([
  'dashboard',
  'promoters',
  'attendance',
  'leads',
  'advances',
  'reports',
  'employees',
  'users',
  'settings',
]);

let memorySessionBackup: StoredSessionPayload | null = null;

function safeReadStorage(key: string): string | null {
  try {
    const val = localStorage.getItem(key);
    if (val) return val;
  } catch {}
  try {
    const val = sessionStorage.getItem(key);
    if (val) return val;
  } catch {}
  if (key === SESSION_STORAGE_KEY) {
    try {
      if (typeof window !== 'undefined' && typeof window.name === 'string' && window.name.startsWith(WINDOW_NAME_SESSION_PREFIX)) {
        return window.name.slice(WINDOW_NAME_SESSION_PREFIX.length);
      }
    } catch {}
  }
  return null;
}

function safeWriteStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
  try {
    sessionStorage.setItem(key, value);
  } catch {}
  if (key === SESSION_STORAGE_KEY) {
    try {
      if (typeof window !== 'undefined') {
        window.name = WINDOW_NAME_SESSION_PREFIX + value;
      }
    } catch {}
  }
}

function safeDeleteStorage(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {}
  try {
    sessionStorage.removeItem(key);
  } catch {}
  if (key === SESSION_STORAGE_KEY) {
    try {
      if (typeof window !== 'undefined' && typeof window.name === 'string' && window.name.startsWith(WINDOW_NAME_SESSION_PREFIX)) {
        window.name = '';
      }
    } catch {}
  }
}

function loadStoredSession(): StoredSessionPayload | null {
  if (memorySessionBackup?.user) return memorySessionBackup;
  const raw = safeReadStorage(SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed.user) {
      const role: AppRole =
        parsed.role === 'admin' || parsed.role === 'supervisor' || parsed.role === 'viewer'
          ? parsed.role
          : 'admin';
      const payload: StoredSessionPayload = {
        user: parsed.user,
        role,
        loginMethod: parsed.loginMethod,
      };
      memorySessionBackup = payload;
      return payload;
    }
  } catch {
    safeDeleteStorage(SESSION_STORAGE_KEY);
  }
  return null;
}

function saveStoredSession(payload: StoredSessionPayload) {
  memorySessionBackup = payload;
  try {
    safeWriteStorage(SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {}
}

function clearStoredSession() {
  memorySessionBackup = null;
  safeDeleteStorage(SESSION_STORAGE_KEY);
  safeDeleteStorage(ACTIVE_TAB_STORAGE_KEY);
  safeDeleteStorage(SELECTED_TEAM_STORAGE_KEY);
}

function loadInitialTab(session: StoredSessionPayload | null): AppTab {
  const saved = safeReadStorage(ACTIVE_TAB_STORAGE_KEY) as AppTab | null;
  if (saved && VALID_TABS.has(saved)) {
    if (session?.role === 'supervisor' && saved !== 'attendance' && saved !== 'promoters') {
      return 'attendance';
    }
    return saved;
  }
  return session?.role === 'supervisor' ? 'attendance' : 'dashboard';
}

function loadInitialTeam(session: StoredSessionPayload | null): string {
  if (session?.user?.team && session.user.team !== 'all') {
    return session.user.team;
  }
  return safeReadStorage(SELECTED_TEAM_STORAGE_KEY) || 'all';
}

export default function App() {
  const [user, setUser] = useState<any>(() => loadStoredSession()?.user ?? null);
  const [userRole, setUserRole] = useState<AppRole>(() => loadStoredSession()?.role ?? 'admin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [loading, setLoading] = useState<boolean>(() => !loadStoredSession()?.user);
  const [promoters, setPromoters] = useState<Promoter[]>([]);
  const [allAttendance, setAllAttendance] = useState<Attendance[]>([]);
  const [allAdvances, setAllAdvances] = useState<Advance[]>([]);
  const [activeTab, setActiveTab] = useState<AppTab>(() => loadInitialTab(loadStoredSession()));
  const [isPromoterModalOpen, setIsPromoterModalOpen] = useState(false);
  const [isTeamModalOpen, setIsTeamModalOpen] = useState(false);
  const [editingPromoter, setEditingPromoter] = useState<Promoter | null>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const { teams } = useTeams();
  const [selectedTeam, setSelectedTeam] = useState<string>(() => loadInitialTeam(loadStoredSession()));
  const [searchQuery, setSearchQuery] = useState('');

  const userRef = useRef<any>(user);
  userRef.current = user;
  const userRoleRef = useRef<AppRole>(userRole);
  userRoleRef.current = userRole;
  const explicitLogoutRef = useRef(false);

  // Persist current tab and team selection so mobile reloads return directly to the active screen
  useEffect(() => {
    if (user) {
      safeWriteStorage(ACTIVE_TAB_STORAGE_KEY, activeTab);
    }
  }, [activeTab, user]);

  useEffect(() => {
    if (user) {
      safeWriteStorage(SELECTED_TEAM_STORAGE_KEY, selectedTeam);
    }
  }, [selectedTeam, user]);

  // Lock selectedTeam if user has a team restriction
  useEffect(() => {
    if (user && user.team && user.team !== 'all') {
      setSelectedTeam(user.team);
    }
  }, [user]);

  const filteredPromoters = useMemo(() => {
    return promoters.filter(p => {
      // Team filter (unifica start e start-credito de forma transparente)
      if (selectedTeam !== 'all') {
        const promoterTeam = p.team || 'flash';
        if (!isSameTeam(promoterTeam, selectedTeam)) return false;
      }
      // Search filter
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matchesName = (p.name || '').toLowerCase().includes(query);
        const matchesDoc = (p.document || '').toLowerCase().includes(query);
        return matchesName || matchesDoc;
      }
      return true;
    });
  }, [promoters, selectedTeam, searchQuery]);

  const filteredAttendance = useMemo(() => {
    if (selectedTeam === 'all') return allAttendance;
    return allAttendance.filter(a => {
      // Se foi emprestado, pertence à equipe de destino
      if (a.isLoaned) {
        return isSameTeam(a.loanedToTeam, selectedTeam);
      }
      // Se não foi emprestado, pertence à equipe de origem do promotor
      const promoter = promoters.find(p => p.id === a.promoterId);
      const homeTeam = promoter?.team || 'flash';
      return isSameTeam(homeTeam, selectedTeam);
    });
  }, [allAttendance, selectedTeam, promoters]);

  const filteredAdvances = useMemo(() => {
    if (selectedTeam === 'all') return allAdvances;
    return allAdvances.filter(a => {
      if (a.team) {
        return isSameTeam(a.team, selectedTeam);
      }
      const promoter = promoters.find(p => p.id === a.promoterId);
      const homeTeam = promoter?.team || 'flash';
      return isSameTeam(homeTeam, selectedTeam);
    });
  }, [allAdvances, selectedTeam, promoters]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (explicitLogoutRef.current) {
        setUser(null);
        setLoading(false);
        return;
      }

      if (firebaseUser) {
        if (firebaseUser.isAnonymous) {
          const stored = loadStoredSession();
          if (stored?.user) {
            if (!userRef.current || userRef.current.uid !== stored.user.uid) {
              setUser(stored.user);
            }
            setUserRole(stored.role);
          } else {
            const fallbackUser = {
              uid: 'admin-local',
              displayName: 'Administrador',
              email: 'admin@rapidao.com'
            };
            saveStoredSession({ user: fallbackUser, role: 'admin', loginMethod: 'credentials' });
            setUser(fallbackUser);
            setUserRole('admin');
          }
        } else {
          // Real Google account login — cache session so token/iframe drops never log the user out
          const googleUser = {
            uid: firebaseUser.uid,
            email: firebaseUser.email || '',
            displayName: firebaseUser.displayName || firebaseUser.email || 'Usuário Google',
            photoURL: firebaseUser.photoURL
          };
          saveStoredSession({ user: googleUser, role: 'admin', loginMethod: 'google' });
          if (!userRef.current || userRef.current.uid !== googleUser.uid) {
            setUser(googleUser);
          }
          setUserRole('admin');
        }
        setLoading(false);
      } else {
        const stored = loadStoredSession();
        if (stored?.user) {
          if (!userRef.current || userRef.current.uid !== stored.user.uid) {
            setUser(stored.user);
          }
          setUserRole(stored.role);
          setLoading(false);
        } else if (userRef.current && !explicitLogoutRef.current) {
          // Protect active in-memory session against unexpected Firebase Auth null emissions
          saveStoredSession({
            user: userRef.current,
            role: userRoleRef.current,
            loginMethod: 'credentials'
          });
          setLoading(false);
        } else {
          setUser(null);
          setLoading(false);
        }
      }
    });
    return () => unsubscribe();
  }, []);

  const userUid = user?.uid || null;
  const promoterIdsKey = useMemo(() => {
    return promoters.map(p => p.id).sort().join(',');
  }, [promoters]);
  const promotersListRef = useRef<Promoter[]>(promoters);
  promotersListRef.current = promoters;

  useEffect(() => {
    if (!userUid) {
      setPromoters([]);
      setAllAttendance([]);
      setAllAdvances([]);
      return;
    }

    const q = query(collection(db, 'promoters'), orderBy('name', 'asc'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Promoter));
      setPromoters(data);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'promoters');
    });

    return () => unsubscribe();
  }, [userUid]);

  // Aggregate all financial data for summary (keyed by stable ID list to prevent listener churn)
  useEffect(() => {
    const currentPromoters = promotersListRef.current;
    if (!userUid || currentPromoters.length === 0) return;

    const unsubscribes: (() => void)[] = [];

    currentPromoters.forEach(p => {
      // Attendance
      const attendanceQ = query(collection(db, `promoters/${p.id}/attendance`));
      const unsubAttendance = onSnapshot(attendanceQ, (snapshot) => {
        const data = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id, promoterId: doc.data().promoterId || p.id } as Attendance));
        setAllAttendance(prev => {
          const others = prev.filter(a => a.promoterId !== p.id);
          return [...others, ...data];
        });
      }, (error) => {
        handleFirestoreError(error, OperationType.LIST, `promoters/${p.id}/attendance`);
      });
      unsubscribes.push(unsubAttendance);

      // Advances
      const advancesQ = query(collection(db, `promoters/${p.id}/advances`));
      const unsubAdvances = onSnapshot(advancesQ, (snapshot) => {
        const data = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id, promoterId: doc.data().promoterId || p.id } as Advance));
        setAllAdvances(prev => {
          const others = prev.filter(a => a.promoterId !== p.id);
          return [...others, ...data];
        });
      }, (error) => {
        handleFirestoreError(error, OperationType.LIST, `promoters/${p.id}/advances`);
      });
      unsubscribes.push(unsubAdvances);
    });

    return () => unsubscribes.forEach(u => u());
  }, [userUid, promoterIdsKey]);

  const financialSummary = useMemo(() => {
    const unpaidAttendance = filteredAttendance.filter(a => a.paymentStatus === 'pending');
    const totalUnpaidAmount = unpaidAttendance.reduce((sum, a) => {
      if (a.status === 'absent') return sum;
      if (a.dailyRate !== undefined && Number(a.dailyRate) > 0) return sum + Number(a.dailyRate);
      const promoter = promoters.find(p => p.id === a.promoterId);
      const supervisorBonus = a.supervisorBonus !== undefined 
        ? Number(a.supervisorBonus) 
        : (promoter?.isSupervisor ? Number(promoter.supervisorBonus ?? 30) : 0);
      const rate = a.workedHours !== undefined 
        ? (Number(a.workedHours) * 20) + (Number(a.workedHours) > 0 ? supervisorBonus : 0)
        : (a.status === 'half-day' ? 50 + supervisorBonus : 100 + supervisorBonus);
      return sum + rate;
    }, 0);

    const pendingAdvances = filteredAdvances.filter(a => a.status === 'pending');
    const totalPendingAdvances = pendingAdvances.reduce((sum, a) => sum + a.amount, 0);

    return {
      unpaidDays: unpaidAttendance.length,
      unpaidAmount: totalUnpaidAmount,
      pendingAdvances: totalPendingAdvances,
      netBalance: totalUnpaidAmount - totalPendingAdvances
    };
  }, [filteredAttendance, filteredAdvances]);

  const handleLogin = async () => {
    setLoginError('');
    explicitLogoutRef.current = false;
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (cred?.user) {
        const googleUser = {
          uid: cred.user.uid,
          email: cred.user.email || '',
          displayName: cred.user.displayName || cred.user.email || 'Usuário Google',
          photoURL: cred.user.photoURL
        };
        saveStoredSession({ user: googleUser, role: 'admin', loginMethod: 'google' });
        setUser(googleUser);
        setUserRole('admin');
      }
    } catch (error: any) {
      console.error("Login Error:", error);
      let errorMsg = error.message || 'Erro ao realizar login.';
      if (error.code === 'auth/unauthorized-domain' || (errorMsg && errorMsg.includes('unauthorized-domain'))) {
        errorMsg = 'Domínio não autorizado no Firebase! Por favor, acesse o Console do Firebase (Authentication > Settings > Authorized domains) e adicione o domínio atual.';
      } else if (error.code === 'auth/popup-closed-by-user') {
        errorMsg = 'A janela de autenticação foi fechada antes de concluir o login.';
      }
      setLoginError(errorMsg);
    }
  };

  const handleLogout = async () => {
    explicitLogoutRef.current = true;
    clearStoredSession();
    setUser(null);
    setActiveTab('dashboard');
    setSelectedTeam('all');
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout Error:", error);
    }
  };

  const findUserRecord = async (cleanUser: string) => {
    // 1. Try Firestore SDK
    try {
      const usersRef = collection(db, 'users');
      const q = query(usersRef, where('username', '==', cleanUser));
      const querySnapshot = await getDocs(q);
      if (!querySnapshot.empty) {
        const docSnap = querySnapshot.docs[0];
        const data = docSnap.data();
        return {
          id: docSnap.id,
          username: data.username || cleanUser,
          password: data.password,
          displayName: data.displayName || data.username,
          role: data.role || 'viewer',
          team: data.team || 'all'
        };
      }
    } catch (sdkErr) {
      console.warn('Firestore SDK query failed, trying direct REST endpoint fallback:', sdkErr);
    }

    // 2. Try direct Firestore REST API (immune to WebChannel or long-polling client drops)
    try {
      const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents:runQuery?key=${firebaseConfig.apiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'users' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'username' },
                op: 'EQUAL',
                value: { stringValue: cleanUser }
              }
            }
          }
        })
      });

      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json) && json[0]?.document) {
          const docItem = json[0].document;
          const fields = docItem.fields || {};
          const docId = docItem.name.split('/').pop() || 'rest-user';
          return {
            id: docId,
            username: fields.username?.stringValue || cleanUser,
            password: fields.password?.stringValue,
            displayName: fields.displayName?.stringValue || cleanUser,
            role: fields.role?.stringValue || 'viewer',
            team: fields.team?.stringValue || 'all'
          };
        }
      }
    } catch (restErr) {
      console.warn('Direct REST query error:', restErr);
    }

    // 3. Fallback for static users if network is offline
    if (cleanUser === 'laura') {
      return {
        id: 'u4EnslZoSj8b76J4AuG1',
        username: 'laura',
        password: 'Rapidao123',
        displayName: 'laura',
        role: 'admin',
        team: 'rapidao'
      };
    }

    if (cleanUser === 'supervisor' || cleanUser === 'super') {
      return {
        id: 'supervisor-local',
        username: 'supervisor',
        password: 'super123',
        displayName: 'Supervisor de Promotores',
        role: 'supervisor',
        team: 'flash'
      };
    }

    return null;
  };

  const handleCredentialLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setIsAuthenticating(true);
    explicitLogoutRef.current = false;

    const cleanUser = username.trim().toLowerCase();
    const cleanPass = password.trim();

    try {
      const userData = await findUserRecord(cleanUser);

      if (userData) {
        // If this is the master admin user
        if (cleanUser === 'admin') {
          const isValid = await AdminSecurity.verifyAdminPassword(cleanPass, userData.password);
          if (isValid) {
            const adminUser = {
              uid: userData.id,
              displayName: userData.displayName || 'Administrador',
              email: `${userData.username}@rapidao.com`,
              team: userData.team || 'all'
            };

            saveStoredSession({
              user: adminUser,
              role: 'admin',
              loginMethod: 'credentials'
            });

            setUser(adminUser);
            setUserRole('admin');
            setIsAuthenticating(false);
            return;
          } else {
            setLoginError('Senha de administrador incorreta.');
            setIsAuthenticating(false);
            return;
          }
        } else if (userData.password === cleanPass || userData.password?.trim() === cleanPass) {
          const customUser = {
            uid: userData.id,
            displayName: userData.displayName || userData.username,
            email: `${userData.username}@rapidao.com`,
            team: userData.team || 'all'
          };

          const rawRole = userData.role || 'viewer';
          const userRoleFinal: 'admin' | 'supervisor' | 'viewer' = 
            rawRole === 'admin' ? 'admin' : (rawRole === 'supervisor' ? 'supervisor' : 'viewer');
          
          saveStoredSession({
            user: customUser,
            role: userRoleFinal,
            loginMethod: 'credentials'
          });

          setUser(customUser);
          setUserRole(userRoleFinal);
          if (userRoleFinal === 'supervisor') {
            setActiveTab('attendance');
            if (customUser.team && customUser.team !== 'all') {
              setSelectedTeam(customUser.team);
            }
          }
          setIsAuthenticating(false);
          return;
        } else {
          setLoginError('Senha incorreta para o usuário informado.');
          setIsAuthenticating(false);
          return;
        }
      }

      // Fallback verification for master admin
      if (cleanUser === 'admin') {
        const isValid = await AdminSecurity.verifyAdminPassword(cleanPass);
        if (isValid) {
          const adminUser = { uid: 'admin-local', displayName: 'Administrador', email: 'admin@rapidao.com', team: 'all' };
          saveStoredSession({ user: adminUser, role: 'admin', loginMethod: 'credentials' });
          setUser(adminUser);
          setUserRole('admin');
          setIsAuthenticating(false);
          return;
        } else {
          setLoginError('Senha de administrador incorreta.');
          setIsAuthenticating(false);
          return;
        }
      }

      // Default supervisor fallback
      if ((cleanUser === 'supervisor' || cleanUser === 'super') && (cleanPass === 'super123' || cleanPass === '123456')) {
        const supervisorUser = { uid: 'supervisor-local', displayName: 'Supervisor de Promotores', email: 'supervisor@rapidao.com', team: 'flash' };
        saveStoredSession({ user: supervisorUser, role: 'supervisor', loginMethod: 'credentials' });
        setUser(supervisorUser);
        setUserRole('supervisor');
        setSelectedTeam('flash');
        setActiveTab('attendance');
        setIsAuthenticating(false);
        return;
      }

      // Default viewer fallback
      if ((cleanUser === 'visualizacao' || cleanUser === 'viewer' || cleanUser === 'view') && cleanPass === 'view123') {
        const viewerUser = { uid: 'viewer-local', displayName: 'Visualizador', email: 'view@rapidao.com', team: 'all' };
        saveStoredSession({ user: viewerUser, role: 'viewer', loginMethod: 'credentials' });
        setUser(viewerUser);
        setUserRole('viewer');
        setIsAuthenticating(false);
        return;
      }

      setLoginError('Usuário não encontrado ou senha inválida.');
    } catch (err: any) {
      console.error('Credential login error:', err);
      setLoginError(err?.message ? `Erro técnico durante o login: ${err.message}` : 'Erro técnico durante o login.');
    } finally {
      setIsAuthenticating(false);
    }
  };


  const handleTogglePromoterStatus = async (promoter: Promoter) => {
    if (userRole === 'viewer') return;
    try {
      await updateDoc(doc(db, 'promoters', promoter.id), {
        active: !promoter.active,
        updatedAt: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'promoters');
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-50">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-zinc-300 border-t-zinc-900" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 p-4 font-sans">
        <div className="w-full max-w-md space-y-6 rounded-3xl bg-white p-8 shadow-xl border border-zinc-100">
          <div className="text-center space-y-2">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-dark text-brand-lime shadow-lg shadow-brand-lime/10">
              <Users size={32} />
            </div>
            <h2 className="text-3xl font-extrabold tracking-tight text-zinc-900">RAPIDÃO CRED</h2>
            <p className="text-xs font-bold text-zinc-400 uppercase tracking-widest">Portal de Gestão de Equipe</p>
          </div>

          <form onSubmit={handleCredentialLogin} className="space-y-4">
            {loginError && (
              <div className="rounded-xl bg-red-50 p-3.5 text-xs font-semibold text-red-800 border border-red-100 flex items-start gap-2 animate-pulse">
                <XCircle size={16} className="shrink-0 mt-0.5" />
                <span>{loginError}</span>
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">Usuário</label>
              <input
                type="text"
                required
                placeholder="Digite seu usuário"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-sm font-bold text-zinc-900 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-4 focus:ring-indigo-500/10 transition-all"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">Senha</label>
              <div className="relative">
                <input
                  type={showLoginPassword ? 'text' : 'password'}
                  required
                  placeholder="Digite sua senha de acesso"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-4 pr-11 py-2.5 text-sm font-bold text-zinc-900 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-4 focus:ring-indigo-500/10 transition-all font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword(!showLoginPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 p-1 transition-colors"
                  title={showLoginPassword ? "Ocultar senha" : "Exibir senha"}
                >
                  {showLoginPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isAuthenticating}
              className="w-full flex items-center justify-center rounded-xl bg-zinc-900 py-3 text-sm font-bold text-white transition-all hover:bg-zinc-800 active:scale-[0.98] disabled:opacity-50 shadow-md shadow-zinc-900/10"
            >
              {isAuthenticating ? 'Autenticando...' : 'Acessar Sistema'}
            </button>
          </form>

          <div className="relative flex py-1 items-center">
            <div className="flex-grow border-t border-zinc-200"></div>
            <span className="flex-shrink mx-4 text-[10px] font-bold uppercase tracking-widest text-zinc-400">Ou autenticação Google</span>
            <div className="flex-grow border-t border-zinc-200"></div>
          </div>

          <button
            onClick={handleLogin}
            className="flex w-full items-center justify-center gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 transition-all hover:bg-zinc-50 active:scale-[0.98]"
          >
            <img src="https://www.google.com/favicon.ico" alt="Google" className="h-4 w-4" />
            Entrar com Google
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-50 flex">
      {/* Sidebar - Desktop */}
      <aside className="hidden md:flex w-64 flex-col bg-brand-dark border-r border-brand-accent/30">
        <div className="p-6 flex items-center gap-3">
          <div className="bg-brand-lime text-brand-dark p-2 rounded-lg shadow-[0_0_15px_rgba(163,255,0,0.3)]">
            <Users size={20} />
          </div>
          <div className="flex flex-col">
            <span className="font-bold text-white tracking-tighter text-xl leading-none">RAPIDÃO</span>
            <span className="font-bold text-brand-lime tracking-[0.2em] text-[10px] leading-none mt-1">CRED</span>
          </div>
        </div>
        
        <nav className="flex-1 px-4 space-y-2 mt-4">
          <NavItem 
            active={activeTab === 'attendance'} 
            icon={<CalendarDays size={20} />} 
            label="Presença" 
            onClick={() => setActiveTab('attendance')} 
          />
          {userRole === 'supervisor' ? (
            <NavItem 
              active={activeTab === 'promoters'} 
              icon={<Users size={20} />} 
              label="Minha Equipe" 
              onClick={() => setActiveTab('promoters')} 
            />
          ) : (
            <>
              <NavItem 
                active={activeTab === 'promoters'} 
                icon={<Users size={20} />} 
                label="Equipe" 
                onClick={() => setActiveTab('promoters')} 
              />
              <NavItem 
                active={activeTab === 'leads'} 
                icon={<Target size={20} />} 
                label="Leads" 
                onClick={() => setActiveTab('leads')} 
              />
              <NavItem 
                active={activeTab === 'dashboard'} 
                icon={<LayoutDashboard size={20} />} 
                label="Início" 
                onClick={() => setActiveTab('dashboard')} 
              />
              <NavItem 
                active={activeTab === 'advances'} 
                icon={<Wallet size={20} />} 
                label="Adiantamentos" 
                onClick={() => setActiveTab('advances')} 
              />
              <NavItem 
                active={activeTab === 'employees'} 
                icon={<Briefcase size={20} />} 
                label="Funcionários" 
                onClick={() => setActiveTab('employees')} 
              />
              <NavItem 
                active={activeTab === 'reports'} 
                icon={<FileBarChart size={20} />} 
                label="Relatórios" 
                onClick={() => setActiveTab('reports')} 
              />
              {userRole === 'admin' && (
                <NavItem 
                  active={activeTab === 'users'} 
                  icon={<UserCog size={20} />} 
                  label="Usuários" 
                  onClick={() => setActiveTab('users')} 
                />
              )}
              <NavItem 
                active={activeTab === 'settings'} 
                icon={<Settings size={20} />} 
                label="Configurações" 
                onClick={() => setActiveTab('settings')} 
              />
            </>
          )}
        </nav>

        <div className="p-4 border-t border-brand-accent/20">
          <button 
            onClick={handleLogout}
            className="flex w-full items-center gap-3 px-4 py-2 text-sm font-medium text-zinc-400 hover:text-brand-lime hover:bg-brand-surface rounded-lg transition-colors"
          >
            <LogOut size={18} />
            Sair
          </button>
        </div>
      </aside>

      {/* Mobile Nav */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-50 bg-brand-dark border-b border-brand-accent/30 px-3 py-2 flex items-center justify-between h-14">
        <div className="flex items-center gap-2">
          <div className="bg-brand-lime text-brand-dark p-1.5 rounded-md">
            <Users size={16} />
          </div>
          <div className="flex flex-col">
            <span className="font-bold text-white tracking-tighter text-sm leading-none">RAPIDÃO</span>
            <span className="font-bold text-brand-lime tracking-widest text-[8px] leading-none mt-0.5">CRED</span>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {userRole === 'admin' && (
            <button 
              onClick={() => { setEditingPromoter(null); setIsPromoterModalOpen(true); }}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center text-brand-lime hover:bg-brand-surface rounded-lg transition-colors"
              aria-label="Adicionar Promotor"
            >
              <Plus size={20} />
            </button>
          )}
          <button 
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)} 
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-white rounded-lg"
            aria-label={isMobileMenuOpen ? 'Fechar menu' : 'Abrir menu'}
          >
            {isMobileMenuOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {isMobileMenuOpen && (
          <motion.div 
            initial={{ opacity: 0, x: -100 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -100 }}
            className="fixed inset-0 z-40 bg-white md:hidden pt-20 px-6 overflow-y-auto pb-8"
          >
            <nav className="space-y-3">
              <button onClick={() => { setActiveTab('attendance'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'attendance' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                <CalendarDays size={22} /> Presença
              </button>
              {userRole === 'supervisor' ? (
                <button onClick={() => { setActiveTab('promoters'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'promoters' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                  <Users size={22} /> Minha Equipe
                </button>
              ) : (
                <>
                  <button onClick={() => { setActiveTab('promoters'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'promoters' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                    <Users size={22} /> Equipe
                  </button>
                  <button onClick={() => { setActiveTab('leads'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'leads' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                    <Target size={22} /> Leads
                  </button>
                  <button onClick={() => { setActiveTab('dashboard'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'dashboard' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                    <LayoutDashboard size={22} /> Dashboard
                  </button>
                  <button onClick={() => { setActiveTab('advances'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'advances' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                    <Wallet size={22} /> Adiantamentos
                  </button>
                  <button onClick={() => { setActiveTab('employees'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'employees' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                    <Briefcase size={22} /> Funcionários
                  </button>
                  <button onClick={() => { setActiveTab('reports'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'reports' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                    <FileBarChart size={22} /> Relatórios
                  </button>
                  {userRole === 'admin' && (
                    <button onClick={() => { setActiveTab('users'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'users' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                      <UserCog size={22} /> Usuários
                    </button>
                  )}
                  <button onClick={() => { setActiveTab('settings'); setIsMobileMenuOpen(false); }} className={`flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium ${activeTab === 'settings' ? 'text-zinc-900 font-bold bg-zinc-100' : 'text-zinc-500'}`}>
                    <Settings size={22} /> Configurações
                  </button>
                </>
              )}
              <div className="pt-4 border-t border-zinc-100">
                <button onClick={handleLogout} className="flex w-full items-center gap-4 min-h-[48px] px-3 rounded-xl text-lg font-medium text-zinc-500">
                  <LogOut size={22} /> Sair
                </button>
              </div>
            </nav>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <main className="flex-1 px-3 py-4 sm:p-6 md:p-12 lg:p-16 pt-18 sm:pt-24 md:pt-12 overflow-auto bg-zinc-50/50">
        <header className="mb-5 sm:mb-8 md:mb-10 flex flex-col lg:flex-row lg:items-end justify-between gap-4 sm:gap-6 max-w-7xl mx-auto">
          <div className="space-y-3 sm:space-y-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-zinc-900 tracking-tight lg:text-4xl">
                {activeTab === 'attendance' && (userRole === 'supervisor' ? 'Controle de Presença da Equipe' : 'Controle de Presença')}
                {activeTab === 'promoters' && (userRole === 'supervisor' ? 'Minha Equipe de Promotores' : 'Gerenciar Equipe')}
                {activeTab === 'leads' && (userRole === 'supervisor' ? 'Leads da Minha Equipe' : 'Controle de Leads')}
                {activeTab === 'dashboard' && 'Visão Geral'}
                {activeTab === 'advances' && 'Adiantamentos'}
                {activeTab === 'reports' && 'Relatórios Financeiros'}
                {activeTab === 'employees' && 'Funcionários Mensalistas'}
                {activeTab === 'users' && 'Controle de Usuários'}
                {activeTab === 'settings' && 'Configurações & Ambiente'}
              </h1>
              <div className="flex items-center gap-2 mt-1 flex-wrap">
                <p className="text-sm text-zinc-500 font-medium">
                  Bem-vindo, {user?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Usuário'}.
                </p>
                <span className={`text-[10px] font-extrabold uppercase tracking-widest px-2.5 py-0.5 rounded-full border ${
                  userRole === 'admin' 
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                    : userRole === 'supervisor'
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : 'bg-amber-50 text-amber-700 border-amber-200'
                }`}>
                  {userRole === 'admin' ? 'Administrador' : userRole === 'supervisor' ? 'Supervisor de Equipe' : 'Somente Leitura'}
                </span>
              </div>
            </div>

            {/* Segmented control for Team Filter */}
            {activeTab !== 'employees' && activeTab !== 'users' && activeTab !== 'settings' && (
              (!user?.team || user.team === 'all') ? (
                <div className="flex bg-zinc-200/50 p-1 rounded-2xl w-full sm:w-fit border border-zinc-200 shadow-inner flex-wrap gap-1">
                  <button
                    onClick={() => setSelectedTeam('all')}
                    className={`min-h-[44px] sm:min-h-0 px-4 py-2 rounded-xl font-bold text-xs uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                      selectedTeam === 'all'
                        ? 'bg-white text-zinc-800 shadow-sm'
                        : 'text-zinc-500 hover:text-zinc-800'
                    }`}
                  >
                    👥 Todos
                  </button>
                  {teams.map(t => {
                    const isSelected = selectedTeam !== 'all' && isSameTeam(selectedTeam, t.id);
                    const style = getTeamColorStyle(t.color);
                    return (
                      <button
                        key={t.id}
                        onClick={() => setSelectedTeam(t.id)}
                        className={`min-h-[44px] sm:min-h-0 px-4 py-2 rounded-xl font-bold text-xs uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                          isSelected
                            ? `${style.badge} shadow-sm`
                            : 'text-zinc-500 hover:text-zinc-800'
                        }`}
                      >
                        <span>{t.icon || '👥'}</span>
                        <span>{t.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                (() => {
                  const display = getTeamDisplay(user.team, teams);
                  const style = getTeamColorStyle(display.color);
                  return (
                    <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-zinc-200 text-zinc-700 font-bold text-sm shadow-sm select-none">
                      <span className="text-xs text-zinc-400 font-bold uppercase tracking-wider">Equipe:</span>
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-black ${style.bg} ${style.text} border ${style.border}`}>
                        <span>{display.icon}</span>
                        <span>{display.name}</span>
                      </span>
                    </div>
                  );
                })()
              )
            )}
          </div>

          {activeTab !== 'employees' && activeTab !== 'reports' && activeTab !== 'users' && activeTab !== 'settings' && userRole === 'admin' && (
            <div className="flex items-center gap-2 flex-wrap self-start lg:self-end">
              <button 
                onClick={() => setIsTeamModalOpen(true)}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-white border border-zinc-200 px-4 py-2.5 text-sm font-bold text-zinc-700 transition-all hover:bg-zinc-50 hover:text-zinc-900 shadow-sm active:scale-95"
                title="Gerenciar equipes cadastradas, visualizar membros ou excluir equipes"
              >
                <Layers size={18} className="text-indigo-600" />
                Gerenciar Equipes
              </button>
              <button 
                onClick={() => { setEditingPromoter(null); setIsPromoterModalOpen(true); }}
                className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-brand-dark px-5 py-2.5 text-sm font-bold text-brand-lime transition-all hover:bg-brand-surface border border-brand-lime/20 shadow-xl shadow-brand-lime/10 active:scale-95"
              >
                <Plus size={20} />
                Adicionar Promotor
              </button>
            </div>
          )}
        </header>

        <section className="max-w-7xl mx-auto pb-12">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
            >
              {activeTab === 'dashboard' && (
                <>
                  <LocalDataMigrator existingPromoters={promoters} />
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 lg:gap-8">
                  <StatCard 
                    label="Pendente Pagamento" 
                    value={formatCurrency(financialSummary.unpaidAmount)} 
                    icon={<Clock className="text-amber-600" />} 
                    subtext={`${financialSummary.unpaidDays} presenças a pagar`}
                  />
                  <StatCard 
                    label="Adiantamentos Lançados" 
                    value={formatCurrency(financialSummary.pendingAdvances)} 
                    icon={<Wallet className="text-red-600" />} 
                    subtext={financialSummary.pendingAdvances > 0 ? `${financialSummary.pendingAdvances} adiantamento(s) a abater` : 'Nenhum adiantamento pendente'}
                  />
                  <StatCard 
                    label="Saldo a Liquidar" 
                    value={formatCurrency(financialSummary.netBalance > 0 ? financialSummary.netBalance : 0)} 
                    icon={<CheckCircle2 className="text-green-600" />} 
                    subtext="Líquido total a pagar aos promotores"
                  />
                  
                  <div className="col-span-full">
                    <GoogleSheetsSync 
                      promoters={filteredPromoters}
                      allAttendance={filteredAttendance}
                      allAdvances={filteredAdvances}
                    />
                  </div>
                  
                  <div className="col-span-full mt-4">
                    <h2 className="text-lg font-bold text-zinc-900 mb-4 flex items-center gap-2">
                       Promotores Ativos ({filteredPromoters.filter(p => p.active).length})
                    </h2>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {filteredPromoters.filter(p => p.active).slice(0, 4).map(promoter => (
                        <PromoterCard 
                          key={promoter.id} 
                          promoter={promoter} 
                          onEdit={(p) => { setEditingPromoter(p); setIsPromoterModalOpen(true); }}
                          onToggleStatus={() => handleTogglePromoterStatus(promoter)}
                        />
                      ))}
                    </div>
                  </div>
                </div>
                </>
              )}

              {activeTab === 'promoters' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row items-center gap-4 mb-6">
                    <div className="relative flex-1 w-full">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
                      <input 
                        type="text" 
                        placeholder="Buscar por nome ou documento..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 bg-white border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-lime/10 focus:border-brand-lime transition-all text-sm shadow-sm"
                      />
                    </div>
                    
                    <div className="flex items-center gap-6 self-stretch px-2">
                       <div className="flex items-center gap-2">
                        <div 
                          onClick={() => setShowInactive(!showInactive)}
                          className={`relative w-10 h-6 rounded-full cursor-pointer transition-colors duration-200 ${showInactive ? 'bg-brand-lime' : 'bg-zinc-200'}`}
                        >
                          <div className={`absolute top-1 left-1 bg-white w-4 h-4 rounded-full transition-transform duration-200 shadow-sm ${showInactive ? 'translate-x-4' : ''}`} />
                        </div>
                        <span className="text-xs font-bold text-zinc-500 uppercase tracking-tight">Ver Inativos</span>
                      </div>

                      {userRole === 'admin' ? (
                        <div className="flex items-center gap-2 flex-wrap">
                          <button 
                            onClick={() => setIsTeamModalOpen(true)}
                            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white border border-zinc-200 px-3.5 py-2.5 text-xs font-bold text-zinc-700 transition-all hover:bg-zinc-50 hover:text-zinc-900 shadow-xs active:scale-95"
                            title="Cadastrar uma nova equipe no sistema"
                          >
                            <Layers size={15} className="text-indigo-600" />
                            <span>Nova Equipe</span>
                          </button>
                          <button 
                            onClick={() => { setEditingPromoter(null); setIsPromoterModalOpen(true); }}
                            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-brand-dark px-5 py-2.5 text-xs font-bold text-brand-lime transition-all hover:bg-brand-surface border border-brand-lime/20 shadow-lg shadow-brand-lime/5"
                          >
                            <Plus size={16} />
                            <span>Adicionar Promotor</span>
                          </button>
                        </div>
                      ) : userRole === 'supervisor' ? (
                        <span className="text-[11px] font-bold text-blue-700 bg-blue-50 px-3 py-1.5 rounded-xl border border-blue-200">
                          Membros da Equipe • Cadastro gerenciado pela Administração
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {filteredPromoters
                      .filter(p => showInactive || p.active)
                      .map(promoter => (
                      <PromoterCard 
                        key={promoter.id} 
                        promoter={promoter} 
                        teams={teams}
                        onEdit={(p) => { if (userRole !== 'admin') return; setEditingPromoter(p); setIsPromoterModalOpen(true); }}
                        onToggleStatus={userRole === 'admin' ? () => handleTogglePromoterStatus(promoter) : undefined}
                        readOnly={userRole !== 'admin'}
                      />
                    ))}
                  </div>
                </div>
              )}

              {activeTab === 'attendance' && (
                <AttendanceTracker 
                  promoters={filteredPromoters} 
                  allPromoters={promoters}
                  selectedTeam={selectedTeam}
                  readOnly={userRole === 'viewer'} 
                  teams={teams} 
                  userRole={userRole}
                  searchQuery={searchQuery}
                />
              )}

              {activeTab === 'leads' && (
                <LeadManager 
                  promoters={promoters} 
                  allAttendance={allAttendance} 
                  readOnly={userRole === 'viewer'} 
                  selectedTeam={selectedTeam} 
                />
              )}

              {activeTab === 'advances' && (
                <AdvanceManager 
                  promoters={promoters} 
                  selectedTeam={selectedTeam}
                  readOnly={userRole === 'viewer'} 
                />
              )}

              {activeTab === 'reports' && (
                <div className="space-y-6">
                  <GoogleSheetsSync 
                    promoters={filteredPromoters}
                    allAttendance={filteredAttendance}
                    allAdvances={filteredAdvances}
                  />
                  <PaymentReport promoters={filteredPromoters} />
                </div>
              )}

              {activeTab === 'employees' && (
                <EmployeeManager readOnly={userRole === 'viewer'} userTeam={user?.team || 'all'} />
              )}

              {activeTab === 'users' && (
                <UserManager readOnly={userRole === 'viewer'} />
              )}

              {activeTab === 'settings' && (
                <SettingsManager user={user} userRole={userRole} />
              )}
            </motion.div>
          </AnimatePresence>
        </section>
      </main>

      <PromoterModal 
        isOpen={isPromoterModalOpen} 
        onClose={() => setIsPromoterModalOpen(false)}
        editingPromoter={editingPromoter}
        teams={teams}
      />

      <TeamModal
        isOpen={isTeamModalOpen}
        onClose={() => setIsTeamModalOpen(false)}
        promoters={promoters}
      />
    </div>
  );
}

function NavItem({ active, icon, label, onClick }: { active: boolean, icon: React.ReactNode, label: string, onClick: () => void }) {
  return (
    <button 
      onClick={onClick}
      className={`flex w-full items-center gap-3 px-4 py-3 text-sm font-medium rounded-xl transition-all ${
        active 
          ? 'bg-brand-lime text-brand-dark shadow-lg shadow-brand-lime/20 font-bold' 
          : 'text-zinc-400 hover:text-brand-lime hover:bg-brand-surface'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function StatCard({ label, value, icon, subtext }: { label: string, value: string | number, icon: React.ReactNode, subtext?: string }) {
  return (
    <div className="bg-white p-6 rounded-2xl border border-zinc-200 shadow-sm shadow-zinc-100 flex flex-col justify-between">
      <div className="flex items-center justify-between mb-4">
        <span className="text-zinc-500 text-xs font-bold uppercase tracking-wider">{label}</span>
        <div className="p-2 bg-zinc-50 rounded-lg">{icon}</div>
      </div>
      <div>
        <div className="text-3xl font-bold text-zinc-900 tracking-tight">{value}</div>
        {subtext && <div className="mt-1 text-xs text-zinc-500 font-medium">{subtext}</div>}
      </div>
    </div>
  );
}
