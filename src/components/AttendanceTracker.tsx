/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Check, X, Clock, ArrowRightLeft, Search, CheckCircle2, SlidersHorizontal } from 'lucide-react';
import { db } from '../lib/firebase';
import { collection, query, where, onSnapshot, setDoc, doc, updateDoc, deleteDoc } from 'firebase/firestore';
import { Promoter, Attendance, OperationType, Team } from '../types';
import { handleFirestoreError, formatDate } from '../lib/utils';
import { useTeams, getTeamDisplay, getTeamColorStyle, isSameTeam, normalizeTeamId } from '../lib/teams';

export const HOURLY_RATE = 20; // R$ 20,00 por hora trabalhada
export const DEFAULT_HOURS = 5; // 5 horas padrão de trabalho

interface AttendanceTrackerProps {
  promoters: Promoter[];
  allPromoters?: Promoter[];
  selectedTeam?: string;
  readOnly?: boolean;
  teams?: Team[];
  userRole?: 'admin' | 'supervisor' | 'viewer';
  searchQuery?: string;
}

export default function AttendanceTracker({ 
  promoters, 
  allPromoters,
  selectedTeam,
  readOnly, 
  teams: propTeams,
  userRole = 'admin',
  searchQuery = ''
}: AttendanceTrackerProps) {
  const { teams: hookTeams } = useTeams();
  const teamsList = propTeams && propTeams.length > 0 ? propTeams : hookTeams;
  const [selectedDate, setSelectedDate] = useState(formatDate(new Date()));
  const [attendanceData, setAttendanceData] = useState<Record<string, Attendance>>({});
  const [inputHours, setInputHours] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [filterLoanedMode, setFilterLoanedMode] = useState<'all' | 'only-loaned' | 'loaned-in' | 'loaned-out'>('all');
  const [showBorrowModal, setShowBorrowModal] = useState(false);
  const [hoursSheetPromoterId, setHoursSheetPromoterId] = useState<string | null>(null);
  const [sheetHoursInput, setSheetHoursInput] = useState<string>('5');
  const [localSearch, setLocalSearch] = useState('');
  const [savedPromoters, setSavedPromoters] = useState<Record<string, boolean>>({});
  const saveTimeoutsRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const getSupervisorBonus = (promoter?: Promoter | null): number => {
    if (!promoter?.isSupervisor) return 0;
    const raw = promoter.supervisorBonus as unknown;
    if (raw === undefined || raw === null || raw === '') return 30;
    const num = Number(raw);
    return Number.isFinite(num) ? num : 30;
  };

  const isSupervisor = userRole === 'supervisor';
  const promotersPool = useMemo(() => {
    return allPromoters && allPromoters.length > 0 ? allPromoters : promoters;
  }, [allPromoters, promoters]);

  const promotersPoolIdsKey = useMemo(() => {
    return promotersPool.map(p => p.id).sort().join(',');
  }, [promotersPool]);

  const promotersPoolRef = useRef<Promoter[]>(promotersPool);
  promotersPoolRef.current = promotersPool;

  useEffect(() => {
    const timeouts = saveTimeoutsRef.current;
    return () => {
      Object.values(timeouts).forEach(clearTimeout);
    };
  }, []);

  const markSaved = (promoterId: string) => {
    if (saveTimeoutsRef.current[promoterId]) {
      clearTimeout(saveTimeoutsRef.current[promoterId]);
    }
    setSavedPromoters(prev => ({ ...prev, [promoterId]: true }));
    saveTimeoutsRef.current[promoterId] = setTimeout(() => {
      setSavedPromoters(prev => {
        const next = { ...prev };
        delete next[promoterId];
        return next;
      });
    }, 1800);
  };

  useEffect(() => {
    const currentPool = promotersPoolRef.current;
    if (currentPool.length === 0) {
      setAttendanceData({});
      setLoading(false);
      return;
    }

    setLoading(true);
    const unsubscribes = currentPool.map(promoter => {
      const q = query(
        collection(db, `promoters/${promoter.id}/attendance`),
        where('date', '==', selectedDate)
      );

      return onSnapshot(q, (snapshot) => {
        if (!snapshot.empty) {
          const data = snapshot.docs[0].data() as Attendance;
          data.id = snapshot.docs[0].id;
          setAttendanceData(prev => ({ ...prev, [promoter.id]: data }));
        } else {
          setAttendanceData(prev => {
            const next = { ...prev };
            delete next[promoter.id];
            return next;
          });
        }
        setLoading(false);
      }, (error) => {
        setLoading(false);
        handleFirestoreError(error, OperationType.LIST, `promoters/${promoter.id}/attendance`);
      });
    });

    return () => unsubscribes.forEach(unsub => unsub());
  }, [selectedDate, promotersPoolIdsKey]);

  const toggleStatus = async (promoterId: string, status: Attendance['status']) => {
    const existing = attendanceData[promoterId];
    const attendanceId = existing?.id || selectedDate;
    const docRef = doc(db, `promoters/${promoterId}/attendance`, attendanceId);
    const promoter = promotersPool.find(p => p.id === promoterId);

    const defaultHours = status === 'present' ? DEFAULT_HOURS : (status === 'half-day' ? 2.5 : 0);
    const targetHours = status === 'absent' ? 0 : defaultHours;
    const supervisorBonus = status !== 'absent' ? getSupervisorBonus(promoter) : 0;
    const calculatedRate = (targetHours * HOURLY_RATE) + supervisorBonus;

    try {
      if (existing && existing.status === status) {
        await deleteDoc(docRef);
        setInputHours(prev => {
          const next = { ...prev };
          delete next[promoterId];
          return next;
        });
      } else {
        const existingLoanedTo = existing?.loanedToTeam || null;
        const existingLoanedFrom = existing?.loanedFromTeam || null;

        await setDoc(docRef, {
          promoterId,
          date: selectedDate,
          status,
          paymentStatus: existing?.paymentStatus || 'pending',
          dailyRate: calculatedRate,
          workedHours: targetHours,
          supervisorBonus: supervisorBonus,
          isLoaned: existing?.isLoaned ?? false,
          loanedToTeam: existingLoanedTo,
          loanedFromTeam: existingLoanedFrom,
          recordedAt: existing?.recordedAt || new Date().toISOString()
        });
        setInputHours(prev => {
          const next = { ...prev };
          delete next[promoterId];
          return next;
        });
      }
      markSaved(promoterId);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `promoters/${promoterId}/attendance`);
    }
  };

  const updateAttendanceField = async (promoterId: string, updates: Partial<Attendance>) => {
    const existing = attendanceData[promoterId];
    if (!existing) return;

    try {
      await updateDoc(doc(db, `promoters/${promoterId}/attendance`, existing.id), updates);
      markSaved(promoterId);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `promoters/${promoterId}/attendance`);
    }
  };

  const getDefaultDestinationTeam = (promoterTeam?: string) => {
    const homeTeam = promoterTeam ? normalizeTeamId(promoterTeam) : 'flash';
    // Prioridade padrão: Time Start Crédito (start-credito), exceto se o promotor já pertencer a ela
    if (!isSameTeam('start-credito', homeTeam)) {
      return 'start-credito';
    }
    const otherTeam = teamsList.find(t => !isSameTeam(t.id, homeTeam));
    if (otherTeam) {
      return normalizeTeamId(otherTeam.id);
    }
    return isSameTeam(homeTeam, 'flash') ? 'rapidao' : 'flash';
  };

  const toggleLoaned = async (promoterId: string, isLoaned: boolean, preferredTargetTeam?: string) => {
    const existing = attendanceData[promoterId];
    const attendanceId = existing?.id || selectedDate;
    const docRef = doc(db, `promoters/${promoterId}/attendance`, attendanceId);
    const promoter = promotersPool.find(p => p.id === promoterId);
    const homeTeam = promoter?.team ? normalizeTeamId(promoter.team) : 'flash';
    const hasValidExistingTarget = Boolean(
      existing?.loanedToTeam && !isSameTeam(existing.loanedToTeam, homeTeam)
    );
    const destinationTeam = isLoaned 
      ? (preferredTargetTeam 
          ? normalizeTeamId(preferredTargetTeam) 
          : (hasValidExistingTarget 
              ? normalizeTeamId(existing!.loanedToTeam) 
              : getDefaultDestinationTeam(homeTeam))) 
      : null;

    try {
      if (existing) {
        await updateDoc(docRef, { 
          isLoaned,
          loanedToTeam: destinationTeam,
          loanedFromTeam: isLoaned ? homeTeam : null
        });
      } else {
        const defaultHours = DEFAULT_HOURS;
        const supervisorBonus = getSupervisorBonus(promoter);
        const calculatedRate = (defaultHours * HOURLY_RATE) + supervisorBonus;
        await setDoc(docRef, {
          promoterId,
          date: selectedDate,
          status: 'present',
          paymentStatus: 'pending',
          dailyRate: calculatedRate,
          workedHours: defaultHours,
          supervisorBonus,
          isLoaned,
          loanedToTeam: destinationTeam,
          loanedFromTeam: isLoaned ? homeTeam : null,
          recordedAt: new Date().toISOString()
        });
      }
      markSaved(promoterId);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `promoters/${promoterId}/attendance`);
    }
  };

  const changeLoanedTeam = async (promoterId: string, targetTeamId: string) => {
    const existing = attendanceData[promoterId];
    const attendanceId = existing?.id || selectedDate;
    const docRef = doc(db, `promoters/${promoterId}/attendance`, attendanceId);
    const promoter = promotersPool.find(p => p.id === promoterId);
    const homeTeam = promoter?.team ? normalizeTeamId(promoter.team) : 'flash';
    const normalizedTarget = normalizeTeamId(targetTeamId);

    try {
      if (existing) {
        await updateDoc(docRef, { 
          isLoaned: true,
          loanedToTeam: normalizedTarget,
          loanedFromTeam: existing.loanedFromTeam || homeTeam
        });
      } else {
        const defaultHours = DEFAULT_HOURS;
        const supervisorBonus = getSupervisorBonus(promoter);
        const calculatedRate = (defaultHours * HOURLY_RATE) + supervisorBonus;
        await setDoc(docRef, {
          promoterId,
          date: selectedDate,
          status: 'present',
          paymentStatus: 'pending',
          dailyRate: calculatedRate,
          workedHours: defaultHours,
          supervisorBonus,
          isLoaned: true,
          loanedToTeam: normalizedTarget,
          loanedFromTeam: homeTeam,
          recordedAt: new Date().toISOString()
        });
      }
      markSaved(promoterId);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `promoters/${promoterId}/attendance`);
    }
  };

  const updateWorkedHours = async (promoterId: string, hours: number) => {
    const existing = attendanceData[promoterId];
    const attendanceId = existing?.id || selectedDate;
    const docRef = doc(db, `promoters/${promoterId}/attendance`, attendanceId);
    const promoter = promotersPool.find(p => p.id === promoterId);

    const cleanHours = Math.max(0, Math.min(24, isNaN(hours) ? 0 : hours));
    const calculatedStatus: Attendance['status'] = cleanHours >= DEFAULT_HOURS 
      ? 'present' 
      : (cleanHours > 0 ? 'half-day' : 'absent');
    const supervisorBonus = calculatedStatus !== 'absent' ? getSupervisorBonus(promoter) : 0;
    const calculatedRate = (cleanHours * HOURLY_RATE) + supervisorBonus;

    try {
      if (existing) {
        await updateDoc(docRef, { 
          workedHours: cleanHours,
          dailyRate: calculatedRate,
          supervisorBonus,
          status: calculatedStatus
        });
      } else {
        await setDoc(docRef, {
          promoterId,
          date: selectedDate,
          status: calculatedStatus,
          paymentStatus: 'pending',
          dailyRate: calculatedRate,
          workedHours: cleanHours,
          supervisorBonus,
          isLoaned: false,
          loanedToTeam: null,
          loanedFromTeam: null,
          recordedAt: new Date().toISOString()
        });
      }
      markSaved(promoterId);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `promoters/${promoterId}/attendance`);
    }
  };

  const parseHoursString = (raw: string): number | null => {
    const normalized = raw.trim().replace(',', '.');
    if (!normalized || normalized === '.') return null;
    const num = Number(normalized);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(24, Number(num.toFixed(2))));
  };

  const formatHoursInputValue = (hours: number): string => {
    return String(hours).replace('.', ',');
  };

  const commitTypedHours = async (promoterId: string, rawOverride?: string) => {
    const raw = rawOverride !== undefined ? rawOverride : inputHours[promoterId];
    if (raw === undefined) return;
    const parsed = parseHoursString(raw);
    setInputHours(prev => {
      const next = { ...prev };
      delete next[promoterId];
      return next;
    });
    if (parsed !== null) {
      await updateWorkedHours(promoterId, parsed);
    }
  };

  const openHoursSheet = (promoterId: string, currentHours: number | null) => {
    const initial = currentHours !== null ? currentHours : DEFAULT_HOURS;
    setSheetHoursInput(formatHoursInputValue(initial));
    setHoursSheetPromoterId(promoterId);
  };

  const moveDate = (days: number) => {
    const current = new Date(selectedDate + 'T00:00:00');
    current.setDate(current.getDate() + days);
    setSelectedDate(formatDate(current));
  };

  const getDayOfWeek = (dateStr: string) => {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    if (!y || !m || !d) return dateStr;
    const date = new Date(y, m - 1, d);
    const days = [
      'Domingo', 
      'Segunda-feira', 
      'Terça-feira', 
      'Quarta-feira', 
      'Quinta-feira', 
      'Sexta-feira', 
      'Sábado'
    ];
    return days[date.getDay()];
  };

  // Day summary metrics
  const dayStats = useMemo(() => {
    let present = 0;
    let halfDay = 0;
    let absent = 0;
    let totalHours = 0;
    let loanedTotal = 0;
    let loanedIn = 0;
    let loanedOut = 0;
    let totalAmount = 0;

    promotersPool.forEach(p => {
      const att = attendanceData[p.id];
      const homeTeam = p.team ? normalizeTeamId(p.team) : 'flash';

      if (att) {
        const isBelongingToCurrentTeam = !selectedTeam || selectedTeam === 'all' || 
          isSameTeam(homeTeam, selectedTeam) || 
          (att.isLoaned && isSameTeam(att.loanedToTeam, selectedTeam));

        if (isBelongingToCurrentTeam) {
          if (att.status === 'present') present++;
          if (att.status === 'half-day') halfDay++;
          if (att.status === 'absent') absent++;
          const hasWorkedHours = att.workedHours !== undefined && att.workedHours !== null && Number.isFinite(Number(att.workedHours));
          const h = hasWorkedHours ? Number(att.workedHours) : (att.status === 'present' ? DEFAULT_HOURS : (att.status === 'half-day' ? 2.5 : 0));
          totalHours += Number.isFinite(h) ? h : 0;

          const supervisorDailyBonus = att.status !== 'absent' ? getSupervisorBonus(p) : 0;
          const pay = att.status === 'absent'
            ? 0
            : (att.dailyRate !== undefined && att.dailyRate !== null && Number(att.dailyRate) > 0 
                ? Number(att.dailyRate) 
                : ((h * HOURLY_RATE) + supervisorDailyBonus));
          totalAmount += Number.isFinite(pay) ? pay : 0;
        }

        if (att.isLoaned) {
          if (!selectedTeam || selectedTeam === 'all') {
            loanedTotal++;
          } else {
            if (isSameTeam(att.loanedToTeam, selectedTeam) && !isSameTeam(homeTeam, selectedTeam)) {
              loanedIn++;
              loanedTotal++;
            } else if (isSameTeam(homeTeam, selectedTeam) && !isSameTeam(att.loanedToTeam, selectedTeam)) {
              loanedOut++;
              loanedTotal++;
            }
          }
        }
      }
    });

    return { 
      present, 
      halfDay, 
      absent, 
      totalHours, 
      loanedTotal, 
      loanedIn, 
      loanedOut, 
      totalAmount, 
      total: promotersPool.length 
    };
  }, [promotersPool, attendanceData, selectedTeam]);

  const visiblePromoters = useMemo(() => {
    return promotersPool
      .filter(p => p.active || attendanceData[p.id])
      .filter(p => {
        const att = attendanceData[p.id];
        const homeTeam = p.team ? normalizeTeamId(p.team) : 'flash';

        // 1. Team filtering:
        if (selectedTeam && selectedTeam !== 'all') {
          const isHome = isSameTeam(homeTeam, selectedTeam);
          const isLoanedIn = Boolean(att?.isLoaned && isSameTeam(att.loanedToTeam, selectedTeam));
          if (!isHome && !isLoanedIn) {
            return false;
          }
        }

        // 2. Search query filter (prop or inline mobile/desktop quick search)
        const combinedSearch = (localSearch || searchQuery).trim().toLowerCase();
        if (combinedSearch) {
          const matchName = p.name?.toLowerCase().includes(combinedSearch);
          const matchDoc = p.document?.toLowerCase().includes(combinedSearch);
          if (!matchName && !matchDoc) return false;
        }

        // 3. Sub-filter: loan modes
        if (filterLoanedMode === 'only-loaned') {
          return Boolean(att?.isLoaned);
        }
        if (filterLoanedMode === 'loaned-in') {
          return Boolean(att?.isLoaned && selectedTeam && selectedTeam !== 'all' && isSameTeam(att.loanedToTeam, selectedTeam) && !isSameTeam(homeTeam, selectedTeam));
        }
        if (filterLoanedMode === 'loaned-out') {
          return Boolean(att?.isLoaned && selectedTeam && selectedTeam !== 'all' && isSameTeam(homeTeam, selectedTeam) && !isSameTeam(att.loanedToTeam, selectedTeam));
        }

        return true;
      });
  }, [promotersPool, attendanceData, selectedTeam, searchQuery, localSearch, filterLoanedMode]);

  // Candidates for borrowing from other teams to the current team
  const borrowCandidates = useMemo(() => {
    if (!selectedTeam || selectedTeam === 'all') return [];
    return promotersPool.filter(p => {
      const home = p.team ? normalizeTeamId(p.team) : 'flash';
      // Promotores de OUTRAS equipes
      return !isSameTeam(home, selectedTeam) && p.active;
    });
  }, [promotersPool, selectedTeam]);

  return (
    <div className="bg-white rounded-2xl border border-zinc-200 overflow-hidden shadow-sm">
      {/* Top Header */}
      <div className="p-4 sm:p-6 border-b border-zinc-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3">
          <div className="p-2.5 bg-zinc-100 rounded-xl text-zinc-600 shrink-0">
            <Calendar size={20} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-bold text-zinc-900 tracking-tight text-base sm:text-lg leading-snug">
                {isSupervisor ? 'Controle de Presença da Equipe' : 'Registro de Presença e Controle Financeiro'}
              </h2>
              {isSupervisor && (
                <span className="text-[11px] font-bold text-blue-700">
                  · Visão do Supervisor
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm font-bold text-indigo-600 mt-0.5 capitalize">
              {getDayOfWeek(selectedDate)}, {new Date(selectedDate + 'T00:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })}
            </p>
          </div>
        </div>
        
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full md:w-auto">
          <div className="flex items-center justify-between gap-1 bg-zinc-50 p-1 rounded-xl border border-zinc-200 flex-1 sm:flex-initial">
            <button
              type="button"
              onClick={() => moveDate(-1)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-white hover:shadow-sm rounded-lg text-zinc-700 transition-all active:scale-95 touch-manipulation"
              title="Dia anterior"
              aria-label="Dia anterior"
            >
              <ChevronLeft size={22} />
            </button>
            <div className="px-2 py-1 text-base sm:text-sm font-extrabold text-zinc-900 tabular-nums flex items-center justify-center">
              <input 
                type="date"
                value={selectedDate}
                onChange={e => e.target.value && setSelectedDate(e.target.value)}
                className="bg-transparent focus:outline-none cursor-pointer font-bold text-base sm:text-sm text-zinc-800 min-h-[44px] sm:min-h-0"
              />
            </div>
            <button
              type="button"
              onClick={() => moveDate(1)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-white hover:shadow-sm rounded-lg text-zinc-700 transition-all active:scale-95 touch-manipulation"
              title="Próximo dia"
              aria-label="Próximo dia"
            >
              <ChevronRight size={22} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSelectedDate(formatDate(new Date()))}
            className={`min-h-[44px] px-4 py-2 text-xs font-extrabold rounded-xl transition-all border touch-manipulation active:scale-95 ${
              selectedDate === formatDate(new Date())
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                : 'text-indigo-600 bg-white hover:bg-indigo-50 border-indigo-200'
            }`}
            title={selectedDate === formatDate(new Date()) ? 'Data de hoje selecionada' : 'Ir para a data de hoje'}
          >
            {selectedDate === formatDate(new Date()) ? 'Hoje' : 'Ir para Hoje'}
          </button>
        </div>
      </div>

      {/* Summary KPI Bar & Quick Search */}
      <div className="px-4 sm:px-6 py-3.5 bg-zinc-50 border-b border-zinc-100 space-y-3 text-xs">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
            <span className="text-zinc-600">Presentes:</span>
            <strong className="text-zinc-900 tabular-nums">{dayStats.present}</strong>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
            <span className="text-zinc-600">Meio Período:</span>
            <strong className="text-zinc-900 tabular-nums">{dayStats.halfDay}</strong>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
            <span className="text-zinc-600">Faltas:</span>
            <strong className="text-zinc-900 tabular-nums">{dayStats.absent}</strong>
          </div>
          <div className="flex items-center gap-1.5 sm:pl-2 sm:border-l sm:border-zinc-200">
            <Clock size={14} className="text-zinc-400 shrink-0" />
            <span className="text-zinc-600">Horas:</span>
            <strong className="text-zinc-900 font-bold tabular-nums">{Number(dayStats.totalHours.toFixed(1)).toLocaleString('pt-BR')}h</strong>
          </div>
          <div className="flex items-center gap-1.5 sm:pl-2 sm:border-l sm:border-zinc-200">
            <span className="text-emerald-600 font-black">R$</span>
            <span className="text-zinc-600">Diárias:</span>
            <strong className="text-emerald-700 font-black tabular-nums">
              R$ {dayStats.totalAmount.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </strong>
          </div>
          <div className="flex items-center gap-1.5 sm:pl-2 sm:border-l sm:border-zinc-200">
            <span className="w-2.5 h-2.5 rounded-full bg-purple-500 shrink-0" />
            <span className="text-zinc-600">Emprestados:</span>
            <strong className={`font-black tabular-nums ${dayStats.loanedTotal > 0 ? 'text-purple-800' : 'text-zinc-900'}`}>
              {dayStats.loanedTotal}
            </strong>
          </div>
        </div>

        {/* Search + Loan Filters + Borrow Quick Action */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 pt-1">
          <div className="relative flex-1 max-w-md">
            <Search size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
            <input
              type="text"
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
              placeholder="Buscar promotor por nome ou CPF..."
              className="w-full min-h-[44px] sm:min-h-[38px] pl-10 pr-10 py-2 bg-white border border-zinc-200 rounded-xl text-base sm:text-sm font-medium text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10"
            />
            {localSearch && (
              <button
                type="button"
                onClick={() => setLocalSearch('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-zinc-400 hover:text-zinc-700 rounded-lg"
                aria-label="Limpar busca"
              >
                <X size={16} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center p-1 bg-zinc-200/60 rounded-xl border border-zinc-200 text-xs gap-1">
              <button
                type="button"
                onClick={() => setFilterLoanedMode('all')}
                className={`min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded-lg font-bold transition-all ${filterLoanedMode === 'all' ? 'bg-white text-zinc-900 shadow-2xs' : 'text-zinc-600 hover:text-zinc-900'}`}
              >
                Todos
              </button>
              {dayStats.loanedIn > 0 && (
                <button
                  type="button"
                  onClick={() => setFilterLoanedMode('loaned-in')}
                  className={`min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1 ${filterLoanedMode === 'loaned-in' ? 'bg-emerald-600 text-white shadow-2xs' : 'text-emerald-700 hover:text-emerald-900'}`}
                  title="Promotores de outros times emprestados para esta equipe"
                >
                  <span>🌟 Recebidos ({dayStats.loanedIn})</span>
                </button>
              )}
              {dayStats.loanedOut > 0 && (
                <button
                  type="button"
                  onClick={() => setFilterLoanedMode('loaned-out')}
                  className={`min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1 ${filterLoanedMode === 'loaned-out' ? 'bg-purple-600 text-white shadow-2xs' : 'text-purple-700 hover:text-purple-900'}`}
                  title="Promotores desta equipe emprestados para outros times"
                >
                  <span>✈️ Enviados ({dayStats.loanedOut})</span>
                </button>
              )}
              {dayStats.loanedTotal > 0 && (
                <button
                  type="button"
                  onClick={() => setFilterLoanedMode('only-loaned')}
                  className={`min-h-[40px] sm:min-h-0 px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1 ${filterLoanedMode === 'only-loaned' ? 'bg-purple-700 text-white shadow-2xs' : 'text-zinc-600 hover:text-purple-700'}`}
                >
                  <span>Emprestados ({dayStats.loanedTotal})</span>
                </button>
              )}
            </div>

            {/* Quick button to borrow from another team */}
            {selectedTeam && selectedTeam !== 'all' && !readOnly && (
              <button
                type="button"
                onClick={() => setShowBorrowModal(true)}
                className="min-h-[44px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs shadow-xs transition-all active:scale-95 cursor-pointer touch-manipulation"
                title="Trazer promotor de outra equipe para trabalhar nesta equipe hoje"
              >
                <ArrowRightLeft size={14} />
                <span>+ Trazer Emprestado</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Supervisor Helper Banner */}
      {isSupervisor && (
        <div className="px-4 sm:px-6 py-2.5 bg-blue-50/80 border-b border-blue-100 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-900 font-medium">
          <span>
            <strong>Painel do Supervisor:</strong> R$ 20,00/h (½h = R$ 10 · 2,5h = R$ 50 · 5h = R$ 100) · Salvamento automático ao tocar.
          </span>
        </div>
      )}

      {/* Mobile Touch-First Card List (< 768px) */}
      <div className="md:hidden bg-zinc-50/60 p-3 space-y-3">
        {visiblePromoters.map(promoter => {
          const attendance = attendanceData[promoter.id];
          const teamDisplay = getTeamDisplay(promoter.team, teamsList);
          const homeTeam = promoter.team ? normalizeTeamId(promoter.team) : 'flash';
          const isSavedJustNow = Boolean(savedPromoters[promoter.id]);

          const rawInput = inputHours[promoter.id];
          const hasPersistedHours = attendance && attendance.workedHours !== undefined && attendance.workedHours !== null && Number.isFinite(Number(attendance.workedHours));
          const persistedHours = attendance
            ? (hasPersistedHours
                ? Number(attendance.workedHours)
                : (attendance.status === 'present' ? DEFAULT_HOURS : (attendance.status === 'half-day' ? 2.5 : 0)))
            : null;
          const currentHoursDisplay = rawInput !== undefined
            ? rawInput
            : (persistedHours !== null ? formatHoursInputValue(persistedHours) : '');

          const parsedInput = rawInput !== undefined ? parseHoursString(rawInput) : null;
          const effectiveHours = rawInput !== undefined
            ? (parsedInput !== null ? parsedInput : persistedHours)
            : persistedHours;

          const supervisorDailyBonus = attendance?.status !== 'absent' ? getSupervisorBonus(promoter) : 0;
          const calculatedPay = attendance?.status === 'absent'
            ? 0
            : (attendance?.dailyRate !== undefined && attendance.dailyRate !== null && Number(attendance.dailyRate) > 0 && rawInput === undefined
                ? Number(attendance.dailyRate)
                : (effectiveHours !== null ? (effectiveHours > 0 ? (effectiveHours * HOURLY_RATE + supervisorDailyBonus) : 0) : null));

          const cardBorderClass = attendance?.status === 'present'
            ? 'border-emerald-300/90'
            : attendance?.status === 'half-day'
            ? 'border-amber-300/90'
            : attendance?.status === 'absent'
            ? 'border-red-200'
            : 'border-zinc-200';

          const stepHoursBase = effectiveHours ?? 0;

          const loanMeta = attendance?.isLoaned ? (() => {
            const isIncoming = Boolean(selectedTeam && selectedTeam !== 'all' && isSameTeam(attendance.loanedToTeam, selectedTeam) && !isSameTeam(homeTeam, selectedTeam));
            const originDisplay = getTeamDisplay(attendance.loanedFromTeam || homeTeam, teamsList);
            const targetDisplay = getTeamDisplay(attendance.loanedToTeam || getDefaultDestinationTeam(homeTeam), teamsList);
            return { isIncoming, originDisplay, targetDisplay };
          })() : null;

          return (
            <div
              key={promoter.id}
              className={`bg-white rounded-2xl border ${cardBorderClass} p-4 shadow-2xs space-y-3.5 transition-colors`}
            >
              {/* Card Header: Promoter Identity + Daily Total */}
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className={`h-11 w-11 rounded-full flex items-center justify-center text-sm font-extrabold shrink-0 transition-colors ${
                    attendance?.status === 'present'
                      ? 'bg-brand-dark text-brand-lime'
                      : attendance?.status === 'half-day'
                      ? 'bg-amber-500 text-white'
                      : attendance?.status === 'absent'
                      ? 'bg-red-100 text-red-700'
                      : 'bg-zinc-100 text-zinc-500'
                  }`}>
                    {(promoter.name || '?').charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-extrabold text-zinc-900 leading-snug break-words">
                      {promoter.name}
                    </h3>
                    <p className="text-xs font-semibold text-zinc-500 mt-0.5 leading-relaxed">
                      {teamDisplay.icon} {teamDisplay.name}
                      {promoter.document ? ` · ${promoter.document}` : ''}
                      {promoter.isSupervisor ? ` · ⭐ Supervisora (+R$ ${getSupervisorBonus(promoter).toFixed(0)})` : ''}
                    </p>
                    {loanMeta && (
                      <p className={`text-xs font-extrabold mt-1 ${loanMeta.isIncoming ? 'text-emerald-700' : 'text-purple-700'}`}>
                        {loanMeta.isIncoming
                          ? `🌟 Emprestado de ${loanMeta.originDisplay.icon} ${loanMeta.originDisplay.name}`
                          : `⇄ Emprestado para ${loanMeta.targetDisplay.icon} ${loanMeta.targetDisplay.name}`}
                      </p>
                    )}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  {calculatedPay !== null ? (
                    <div key="pay-val" className={`text-lg font-black tabular-nums leading-tight ${
                      calculatedPay > 0 ? 'text-emerald-700' : 'text-zinc-400'
                    }`}>
                      R$ {calculatedPay.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                  ) : (
                    <div key="pay-none" className="text-xs font-bold text-zinc-400">Não marcado</div>
                  )}
                  <div className="mt-0.5 text-[11px] font-bold tabular-nums">
                    {isSavedJustNow ? (
                      <span key="status-saved" className="text-emerald-600 inline-flex items-center gap-1">
                        <CheckCircle2 size={12} /> <span>Salvo</span>
                      </span>
                    ) : attendance ? (
                      <span key="status-hours" className="text-zinc-500">
                        {effectiveHours === 0.5 ? '½h' : `${String(effectiveHours ?? 0).replace('.', ',')}h`} confirmadas
                      </span>
                    ) : (
                      <span key="status-empty" className="text-zinc-400">Toque para marcar</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Primary Touch Action: 3 Large Labeled Presence Buttons */}
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => toggleStatus(promoter.id, 'present')}
                  className={`min-h-[54px] px-2 py-2.5 rounded-xl border-2 font-extrabold text-xs flex flex-col items-center justify-center gap-1 transition-all active:scale-[0.97] touch-manipulation ${
                    readOnly ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    attendance?.status === 'present'
                      ? 'bg-brand-lime text-brand-dark border-brand-lime shadow-sm'
                      : 'bg-white text-zinc-600 border-zinc-200 hover:border-emerald-400 hover:text-emerald-700'
                  }`}
                >
                  <Check size={19} strokeWidth={2.75} />
                  <span className="whitespace-nowrap leading-none">Presente</span>
                </button>

                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => toggleStatus(promoter.id, 'half-day')}
                  className={`min-h-[54px] px-2 py-2.5 rounded-xl border-2 font-extrabold text-xs flex flex-col items-center justify-center gap-1 transition-all active:scale-[0.97] touch-manipulation ${
                    readOnly ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    attendance?.status === 'half-day'
                      ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                      : 'bg-white text-zinc-600 border-zinc-200 hover:border-amber-400 hover:text-amber-700'
                  }`}
                >
                  <Clock size={19} strokeWidth={2.5} />
                  <span className="whitespace-nowrap leading-none">Meio Período</span>
                </button>

                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => toggleStatus(promoter.id, 'absent')}
                  className={`min-h-[54px] px-2 py-2.5 rounded-xl border-2 font-extrabold text-xs flex flex-col items-center justify-center gap-1 transition-all active:scale-[0.97] touch-manipulation ${
                    readOnly ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'
                  } ${
                    attendance?.status === 'absent'
                      ? 'bg-red-600 text-white border-red-600 shadow-sm'
                      : 'bg-white text-zinc-600 border-zinc-200 hover:border-red-400 hover:text-red-700'
                  }`}
                >
                  <X size={19} strokeWidth={2.75} />
                  <span className="whitespace-nowrap leading-none">Falta</span>
                </button>
              </div>

              {/* Worked Hours Stepper, Quick Presets & Mobile Picker Sheet Trigger */}
              <div className="bg-zinc-50 rounded-xl p-3 border border-zinc-200/80 space-y-2.5">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-bold text-zinc-700">Horas Trabalhadas</span>
                  <span className="font-semibold text-zinc-500 tabular-nums">
                    R$ 20,00/h {effectiveHours !== null && effectiveHours > 0 ? `· R$ ${((effectiveHours * HOURLY_RATE) + supervisorDailyBonus).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}
                  </span>
                </div>

                {/* Spacious 3-part Stepper + Text-Decimal Input */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={readOnly || stepHoursBase <= 0}
                    onClick={() => {
                      const nextHours = Math.max(0, Number((stepHoursBase - 0.5).toFixed(2)));
                      setInputHours(prev => {
                        const next = { ...prev };
                        delete next[promoter.id];
                        return next;
                      });
                      updateWorkedHours(promoter.id, nextHours);
                    }}
                    className="h-12 w-[66px] shrink-0 rounded-xl border border-zinc-200 bg-white hover:bg-zinc-100 active:scale-95 font-extrabold text-sm text-zinc-700 flex items-center justify-center transition-all disabled:opacity-40 touch-manipulation"
                    aria-label="Diminuir meia hora"
                  >
                    -0,5h
                  </button>

                  <div className="relative flex-1 min-w-0">
                    <input
                      type="text"
                      inputMode="decimal"
                      disabled={readOnly}
                      value={currentHoursDisplay}
                      placeholder={attendance ? '5' : '0'}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val !== '' && !/^[0-9]*[.,]?[0-9]*$/.test(val)) return;
                        setInputHours(prev => ({ ...prev, [promoter.id]: val }));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.currentTarget.blur();
                        }
                      }}
                      onBlur={() => {
                        commitTypedHours(promoter.id);
                      }}
                      className="w-full h-12 bg-white border border-zinc-200 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 rounded-xl pl-3 pr-8 text-lg font-black text-zinc-900 text-center tabular-nums focus:outline-none disabled:opacity-50"
                      aria-label={`Horas trabalhadas de ${promoter.name}`}
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-zinc-400 pointer-events-none">
                      h
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={readOnly || stepHoursBase >= 24}
                    onClick={() => {
                      const nextHours = Math.min(24, Number((stepHoursBase + 0.5).toFixed(2)));
                      setInputHours(prev => {
                        const next = { ...prev };
                        delete next[promoter.id];
                        return next;
                      });
                      updateWorkedHours(promoter.id, nextHours);
                    }}
                    className="h-12 w-[66px] shrink-0 rounded-xl border border-zinc-200 bg-white hover:bg-zinc-100 active:scale-95 font-extrabold text-sm text-zinc-700 flex items-center justify-center transition-all disabled:opacity-40 touch-manipulation"
                    aria-label="Aumentar meia hora"
                  >
                    +0,5h
                  </button>
                </div>

                {/* Explicit Confirm button appears when typing custom value */}
                {rawInput !== undefined && parsedInput !== null && (
                  <button
                    type="button"
                    disabled={readOnly}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => commitTypedHours(promoter.id, rawInput)}
                    className="w-full min-h-[46px] px-4 rounded-xl bg-brand-dark text-brand-lime font-extrabold text-sm flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-all touch-manipulation"
                  >
                    <Check size={17} strokeWidth={2.75} />
                    <span>Confirmar {formatHoursInputValue(parsedInput)}h (R$ {((parsedInput * HOURLY_RATE) + (parsedInput > 0 ? getSupervisorBonus(promoter) : 0)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})</span>
                  </button>
                )}

                {/* Quick Shift Presets + Dedicated Hour Grid Trigger */}
                <div className="grid grid-cols-4 gap-1.5">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => {
                      setInputHours(prev => {
                        const next = { ...prev };
                        delete next[promoter.id];
                        return next;
                      });
                      updateWorkedHours(promoter.id, 0.5);
                    }}
                    className={`min-h-[46px] px-1 rounded-xl text-xs font-extrabold border flex flex-col items-center justify-center leading-tight transition-all active:scale-95 touch-manipulation ${
                      effectiveHours === 0.5
                        ? 'bg-amber-100 text-amber-900 border-amber-300 shadow-2xs'
                        : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-100'
                    }`}
                  >
                    <span>½h</span>
                    <span className="text-[10px] font-semibold opacity-75">R$ 10</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => {
                      setInputHours(prev => {
                        const next = { ...prev };
                        delete next[promoter.id];
                        return next;
                      });
                      updateWorkedHours(promoter.id, 2.5);
                    }}
                    className={`min-h-[46px] px-1 rounded-xl text-xs font-extrabold border flex flex-col items-center justify-center leading-tight transition-all active:scale-95 touch-manipulation ${
                      effectiveHours === 2.5
                        ? 'bg-amber-100 text-amber-900 border-amber-300 shadow-2xs'
                        : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-100'
                    }`}
                  >
                    <span>2,5h</span>
                    <span className="text-[10px] font-semibold opacity-75">R$ 50</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => {
                      setInputHours(prev => {
                        const next = { ...prev };
                        delete next[promoter.id];
                        return next;
                      });
                      updateWorkedHours(promoter.id, 5);
                    }}
                    className={`min-h-[46px] px-1 rounded-xl text-xs font-extrabold border flex flex-col items-center justify-center leading-tight transition-all active:scale-95 touch-manipulation ${
                      effectiveHours === 5
                        ? 'bg-emerald-100 text-emerald-900 border-emerald-300 shadow-2xs'
                        : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-100'
                    }`}
                  >
                    <span>5h</span>
                    <span className="text-[10px] font-semibold opacity-75">R$ 100</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => openHoursSheet(promoter.id, effectiveHours)}
                    className="min-h-[46px] px-1 rounded-xl text-xs font-extrabold border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 flex flex-col items-center justify-center leading-tight transition-all active:scale-95 touch-manipulation disabled:opacity-40"
                    title="Escolher outra quantidade de horas"
                  >
                    <SlidersHorizontal size={14} className="mb-0.5" />
                    <span className="text-[10px]">Outras</span>
                  </button>
                </div>
              </div>

              {/* Mobile Loan & Payment Controls */}
              <div className="space-y-2">
                {attendance?.isLoaned ? (
                  <div key="mobile-loaned-card" className="p-3 bg-purple-50/90 border border-purple-200 rounded-xl space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black uppercase tracking-wider text-purple-900 flex items-center gap-1.5">
                        <ArrowRightLeft size={14} className="text-purple-700" />
                        <span>Emprestado para:</span>
                      </span>
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={() => toggleLoaned(promoter.id, false)}
                          className="min-h-[44px] px-3 rounded-xl text-xs text-red-700 bg-white border border-red-200 font-bold hover:bg-red-50 active:scale-95 transition-all touch-manipulation"
                        >
                          ✕ Cancelar
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      {teamsList
                        .filter(t => !isSameTeam(t.id, promoter.team))
                        .sort((a, b) => {
                          const aIsStart = normalizeTeamId(a.id) === 'start-credito' ? 0 : 1;
                          const bIsStart = normalizeTeamId(b.id) === 'start-credito' ? 0 : 1;
                          return aIsStart - bIsStart;
                        })
                        .map(t => {
                          const isTarget = isSameTeam(attendance.loanedToTeam || getDefaultDestinationTeam(promoter.team), t.id);
                          const style = getTeamColorStyle(t.color);
                          return (
                            <button
                              key={t.id}
                              type="button"
                              disabled={readOnly}
                              onClick={() => changeLoanedTeam(promoter.id, t.id)}
                              className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 border touch-manipulation active:scale-95 ${
                                isTarget
                                  ? `${style.badge} ring-2 ring-purple-500 shadow-xs`
                                  : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-100'
                              }`}
                            >
                              <span>{t.icon || '👥'}</span>
                              <span className="truncate">{t.name}</span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                ) : (
                  <button
                    key="mobile-loan-btn"
                    type="button"
                    disabled={readOnly}
                    onClick={() => toggleLoaned(promoter.id, true)}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-200 bg-zinc-50 hover:bg-purple-50 hover:text-purple-800 hover:border-purple-300 text-xs font-bold text-zinc-700 transition-all active:scale-[0.98] disabled:opacity-50 touch-manipulation"
                  >
                    <ArrowRightLeft size={15} className="text-zinc-500" />
                    <span>Emprestar para outra equipe</span>
                  </button>
                )}

                {!isSupervisor && attendance && (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => updateAttendanceField(promoter.id, { paymentStatus: attendance.paymentStatus === 'paid' ? 'pending' : 'paid' })}
                    className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-extrabold uppercase tracking-wider transition-all shadow-xs active:scale-[0.98] touch-manipulation ${
                      readOnly ? 'opacity-85 cursor-default' : ''
                    } ${
                      attendance.paymentStatus === 'paid'
                        ? 'bg-brand-lime text-brand-dark border border-brand-lime'
                        : 'bg-amber-50 text-amber-800 border border-amber-200'
                    }`}
                  >
                    {attendance.paymentStatus === 'paid' ? <Check size={16} /> : <Clock size={16} />}
                    <span>{attendance.paymentStatus === 'paid' ? 'Pagamento Quitado' : 'Pagamento Pendente'}</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {visiblePromoters.length === 0 && (
          <div className="p-10 text-center text-sm text-zinc-500 font-medium bg-white rounded-2xl border border-zinc-200">
            {filterLoanedMode === 'only-loaned' || filterLoanedMode === 'loaned-in' || filterLoanedMode === 'loaned-out'
              ? 'Nenhum promotor emprestado encontrado com os filtros selecionados nesta data.'
              : 'Nenhum promotor encontrado para registrar presença.'}
          </div>
        )}
      </div>

      {/* Desktop Table (>= 768px) */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-zinc-50 text-zinc-500 text-[10px] uppercase font-bold tracking-widest border-b border-zinc-100">
            <tr>
              <th className="px-6 py-4">Promotor</th>
              <th className="px-6 py-4">Presença</th>
              <th className="px-6 py-4 text-center">Horas Trabalhadas</th>
              <th className="px-6 py-4 text-center">
                <div className="flex flex-col items-center">
                  <span>A Receber</span>
                  <span className="text-[9px] font-bold text-emerald-600 normal-case">(R$ 20,00/h)</span>
                </div>
              </th>
              <th className="px-6 py-4 text-center">Emprestado?</th>
              {!isSupervisor && (
                <th className="px-6 py-4 text-right">Pagamento</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {visiblePromoters.map(promoter => {
              const attendance = attendanceData[promoter.id];
              const teamDisplay = getTeamDisplay(promoter.team, teamsList);
              const teamStyle = getTeamColorStyle(teamDisplay.color);
              
              // Local input or persisted hours
              const rawInput = inputHours[promoter.id];
              const hasPersistedHours = attendance && attendance.workedHours !== undefined && attendance.workedHours !== null && Number.isFinite(Number(attendance.workedHours));
              const currentHoursDisplay = rawInput !== undefined
                ? rawInput
                : (attendance 
                    ? (hasPersistedHours 
                        ? String(attendance.workedHours) 
                        : (attendance.status === 'present' ? '5' : (attendance.status === 'half-day' ? '2.5' : '0')))
                    : '');

              const parsedInput = rawInput !== undefined && rawInput !== '' 
                ? parseFloat(rawInput.replace(',', '.')) 
                : null;
              const effectiveHours = parsedInput !== null && !isNaN(parsedInput)
                ? parsedInput
                : (attendance 
                    ? (hasPersistedHours 
                        ? Number(attendance.workedHours) 
                        : (attendance.status === 'present' ? DEFAULT_HOURS : (attendance.status === 'half-day' ? 2.5 : 0)))
                    : null);

              const supervisorDailyBonus = attendance?.status !== 'absent' ? getSupervisorBonus(promoter) : 0;
              const calculatedPay = attendance?.status === 'absent'
                ? 0
                : (attendance?.dailyRate !== undefined && attendance.dailyRate !== null && Number(attendance.dailyRate) > 0
                    ? Number(attendance.dailyRate)
                    : (effectiveHours !== null ? (effectiveHours > 0 ? (effectiveHours * HOURLY_RATE + supervisorDailyBonus) : 0) : null));

              return (
                <tr key={promoter.id} className="hover:bg-zinc-50/50 transition-colors group">
                  {/* Promoter Info */}
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                      <div className={`h-9 w-9 rounded-full flex items-center justify-center text-xs font-bold transition-all shrink-0 ${
                        attendance ? 'bg-brand-dark text-brand-lime shadow-sm' : 'bg-zinc-100 text-zinc-400'
                      }`}>
                        {(promoter.name || '?').charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-extrabold text-zinc-900 leading-snug">{promoter.name}</span>
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider ${teamStyle.bg} ${teamStyle.text} border ${teamStyle.border}`}>
                            <span>{teamDisplay.icon}</span>
                            <span>{teamDisplay.name}</span>
                          </span>
                          {promoter.isSupervisor && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider bg-amber-100 text-amber-900 border border-amber-300 shadow-2xs">
                              <span>⭐</span> Supervisora (+R$ {getSupervisorBonus(promoter).toFixed(2)})
                            </span>
                          )}
                          {attendance?.isLoaned && (() => {
                            const homeTeam = promoter.team ? normalizeTeamId(promoter.team) : 'flash';
                            const isIncoming = Boolean(selectedTeam && selectedTeam !== 'all' && isSameTeam(attendance.loanedToTeam, selectedTeam) && !isSameTeam(homeTeam, selectedTeam));
                            const originDisplay = getTeamDisplay(attendance.loanedFromTeam || homeTeam, teamsList);
                            const targetDisplay = getTeamDisplay(attendance.loanedToTeam || getDefaultDestinationTeam(homeTeam), teamsList);
                            
                            if (isIncoming) {
                              return (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-900 border border-emerald-300 shadow-2xs">
                                  <span>🌟</span>
                                  <span>Emprestado de: {originDisplay.icon} {originDisplay.name}</span>
                                </span>
                              );
                            }

                            return (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-purple-100 text-purple-900 border border-purple-300 shadow-2xs">
                                <ArrowRightLeft size={10} className="text-purple-700" />
                                <span>Emprestado para:</span>
                                <span className="font-extrabold text-purple-950 underline decoration-purple-400">
                                  {targetDisplay.icon} {targetDisplay.name}
                                </span>
                              </span>
                            );
                          })()}
                        </div>
                        <div className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider mt-0.5">{promoter.document}</div>
                      </div>
                    </div>
                  </td>

                  {/* Presence Status Buttons */}
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-2">
                      <StatusButton 
                        active={attendance?.status === 'present'} 
                        icon={<Check size={15} />} 
                        activeColor="green"
                        title="Presente (5 horas padrão = R$ 100,00)"
                        onClick={() => toggleStatus(promoter.id, 'present')} 
                        disabled={readOnly}
                      />
                      <StatusButton 
                        active={attendance?.status === 'half-day'} 
                        icon={<Clock size={15} />} 
                        activeColor="yellow"
                        title="Meio Período (2,5 horas padrão = R$ 50,00)"
                        onClick={() => toggleStatus(promoter.id, 'half-day')} 
                        disabled={readOnly}
                      />
                      <StatusButton 
                        active={attendance?.status === 'absent'} 
                        icon={<X size={15} />} 
                        activeColor="red"
                        title="Falta (0 horas = R$ 0,00)"
                        onClick={() => toggleStatus(promoter.id, 'absent')} 
                        disabled={readOnly}
                      />
                    </div>
                  </td>

                  {/* Worked Hours Input & Quick Presets */}
                  <td className="px-6 py-4 text-center">
                    <div className="flex flex-col items-center gap-1.5">
                      <div className="flex items-center justify-center gap-1.5">
                        <input 
                          type="text"
                          inputMode="decimal"
                          disabled={readOnly}
                          value={currentHoursDisplay}
                          placeholder={attendance ? '5' : '0'}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val !== '' && !/^[0-9]*[.,]?[0-9]*$/.test(val)) return;
                            setInputHours(prev => ({ ...prev, [promoter.id]: val }));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.currentTarget.blur();
                            }
                          }}
                          onBlur={() => {
                            commitTypedHours(promoter.id);
                          }}
                          className="w-16 bg-zinc-50 border border-zinc-200 hover:border-zinc-300 focus:border-indigo-500 focus:bg-white rounded-xl px-2 py-1.5 text-xs font-bold text-zinc-900 text-center focus:outline-none transition-all disabled:opacity-50"
                          title="Digite as horas trabalhadas (ex: 0,5 para meia hora, 1, 2,5, 5) e pressione Enter"
                        />
                        <span className="text-xs font-bold text-zinc-400">h</span>
                      </div>

                      {/* Quick Presets for Common Shifts */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => {
                            setInputHours(prev => {
                              const next = { ...prev };
                              delete next[promoter.id];
                              return next;
                            });
                            updateWorkedHours(promoter.id, 0.5);
                          }}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold border transition-all ${
                            effectiveHours === 0.5
                              ? 'bg-amber-100 text-amber-800 border-amber-300 shadow-2xs'
                              : 'bg-zinc-100/80 hover:bg-zinc-200/90 text-zinc-600 border-zinc-200'
                          }`}
                          title="Metade de 1 hora (30 minutos) = R$ 10,00"
                        >
                          ½h (R$ 10)
                        </button>
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => {
                            setInputHours(prev => {
                              const next = { ...prev };
                              delete next[promoter.id];
                              return next;
                            });
                            updateWorkedHours(promoter.id, 2.5);
                          }}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold border transition-all ${
                            effectiveHours === 2.5
                              ? 'bg-amber-100 text-amber-800 border-amber-300 shadow-2xs'
                              : 'bg-zinc-100/80 hover:bg-zinc-200/90 text-zinc-600 border-zinc-200'
                          }`}
                          title="Meio período padrão (2,5 horas) = R$ 50,00"
                        >
                          2,5h
                        </button>
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => {
                            setInputHours(prev => {
                              const next = { ...prev };
                              delete next[promoter.id];
                              return next;
                            });
                            updateWorkedHours(promoter.id, 5);
                          }}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold border transition-all ${
                            effectiveHours === 5
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-300 shadow-2xs'
                              : 'bg-zinc-100/80 hover:bg-zinc-200/90 text-zinc-600 border-zinc-200'
                          }`}
                          title="Dia completo padrão (5 horas) = R$ 100,00"
                        >
                          5h
                        </button>
                      </div>
                    </div>
                  </td>

                  {/* Calculated Pay (R$ 20/h) */}
                  <td className="px-6 py-4 text-center">
                    {calculatedPay !== null ? (
                      <div className="inline-flex flex-col items-center">
                        <div className={`inline-flex items-center gap-1 px-3 py-1 rounded-xl text-xs font-black tabular-nums border shadow-2xs ${
                          calculatedPay > 0 
                            ? (effectiveHours === 0.5 
                                ? 'bg-amber-50 text-amber-800 border-amber-200' 
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200')
                            : 'bg-zinc-50 text-zinc-400 border-zinc-200'
                        }`}>
                          <span>R$</span>
                          <span>{calculatedPay.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                        <span className="text-[10px] text-zinc-400 font-medium mt-0.5">
                          {effectiveHours === 0.5 ? '½h (30 min) × R$ 20,00' : `${String(effectiveHours ?? 0).replace('.', ',')}h × R$ 20,00`}
                        </span>
                      </div>
                    ) : (
                      <span className="text-zinc-300 text-xs font-bold">---</span>
                    )}
                  </td>

                  {/* Loaned Column: Clear, Prominent, 1-Click Team Selection */}
                  <td className="px-6 py-4 text-center">
                    {attendance?.isLoaned ? (
                      <div className="inline-flex flex-col items-center gap-1.5 p-2 bg-purple-50/95 border-2 border-purple-300 rounded-2xl shadow-sm min-w-[210px]">
                        <div className="flex items-center justify-between w-full px-1">
                          <span className="text-[10px] font-black uppercase tracking-wider text-purple-900 flex items-center gap-1">
                            <ArrowRightLeft size={12} className="text-purple-700" />
                            Emprestado para:
                          </span>
                          {!readOnly && (
                            <button 
                              type="button"
                              onClick={() => toggleLoaned(promoter.id, false)}
                              className="text-[10px] text-zinc-400 hover:text-red-600 font-bold px-1.5 py-0.5 rounded-md hover:bg-white transition-colors border border-transparent hover:border-red-200 cursor-pointer"
                              title="Remover empréstimo (devolver à equipe original)"
                            >
                              ✕ Cancelar
                            </button>
                          )}
                        </div>

                        {/* Team Buttons (Immediate 1-Click Selection, Start Crédito prioritized first) */}
                        <div className="flex flex-wrap items-center justify-center gap-1 w-full pt-0.5">
                          {teamsList
                            .filter(t => !isSameTeam(t.id, promoter.team))
                            .sort((a, b) => {
                              const aIsStart = normalizeTeamId(a.id) === 'start-credito' ? 0 : 1;
                              const bIsStart = normalizeTeamId(b.id) === 'start-credito' ? 0 : 1;
                              return aIsStart - bIsStart;
                            })
                            .map(t => {
                              const isTarget = isSameTeam(attendance.loanedToTeam || getDefaultDestinationTeam(promoter.team), t.id);
                              const style = getTeamColorStyle(t.color);
                              return (
                                <button
                                  key={t.id}
                                  type="button"
                                  disabled={readOnly}
                                  onClick={() => changeLoanedTeam(promoter.id, t.id)}
                                  className={`px-2.5 py-1 rounded-xl text-xs font-black transition-all flex items-center gap-1 border cursor-pointer ${
                                    isTarget
                                      ? `${style.badge} shadow-sm scale-105 ring-2 ring-purple-500 font-extrabold`
                                      : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-100 hover:border-zinc-300'
                                  }`}
                                  title={`Emprestar para ${t.name}`}
                                >
                                  <span>{t.icon || '👥'}</span>
                                  <span>{t.name}</span>
                                </button>
                              );
                            })}
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => toggleLoaned(promoter.id, true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-zinc-200 bg-zinc-50 hover:bg-purple-50 hover:text-purple-800 hover:border-purple-300 text-xs font-bold text-zinc-600 transition-all cursor-pointer shadow-2xs hover:shadow-xs active:scale-95 disabled:opacity-50"
                        title="Emprestar este promotor (prioridade: Time Start Crédito)"
                      >
                        <ArrowRightLeft size={13} className="text-zinc-400" />
                        <span>Emprestar</span>
                      </button>
                    )}
                  </td>

                  {/* Admin Only: Payment Status */}
                  {!isSupervisor && (
                    <td className="px-6 py-4 text-right">
                      {attendance ? (
                        <button 
                          type="button"
                          disabled={readOnly}
                          onClick={() => updateAttendanceField(promoter.id, { paymentStatus: attendance.paymentStatus === 'paid' ? 'pending' : 'paid' })}
                          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-bold uppercase tracking-widest transition-all shadow-sm ${readOnly ? 'opacity-85 cursor-default' : ''} ${
                            attendance.paymentStatus === 'paid' 
                              ? 'bg-brand-lime text-brand-dark border border-brand-lime shadow-brand-lime/10' 
                              : 'bg-amber-50 text-amber-700 border border-amber-200'
                          }`}
                        >
                          {attendance.paymentStatus === 'paid' ? <Check size={14} /> : <Clock size={14} />}
                          {attendance.paymentStatus === 'paid' ? 'Quitado' : 'Pendente'}
                        </button>
                      ) : null}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>

        {visiblePromoters.length === 0 && (
          <div className="p-16 text-center text-zinc-500 font-medium">
            {filterLoanedMode === 'only-loaned' || filterLoanedMode === 'loaned-in' || filterLoanedMode === 'loaned-out'
              ? 'Nenhum promotor emprestado encontrado com os filtros selecionados nesta data.' 
              : 'Nenhum promotor cadastrado para registrar presença nesta equipe.'}
          </div>
        )}
      </div>

      {/* Modal to borrow a promoter from another team into the currently viewed team */}
      {showBorrowModal && selectedTeam && selectedTeam !== 'all' && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-zinc-950/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl shadow-2xl border border-zinc-200 w-full max-w-md p-6 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2.5 rounded-xl bg-purple-100 text-purple-700">
                  <ArrowRightLeft size={20} />
                </div>
                <div>
                  <h3 className="font-extrabold text-zinc-900 text-base leading-tight">
                    Trazer Promotor Emprestado
                  </h3>
                  <p className="text-xs text-zinc-500 font-medium">
                    Para: <strong className="text-purple-900">{getTeamDisplay(selectedTeam, teamsList).name}</strong> em {selectedDate}
                  </p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setShowBorrowModal(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 transition-colors"
                aria-label="Fechar"
              >
                <X size={20} />
              </button>
            </div>

            <p className="text-xs text-zinc-600 mb-3">
              Selecione abaixo um promotor de outra equipe para trabalhar nesta equipe hoje. Ele será marcado como presente e contabilizado para esta equipe:
            </p>

            <div className="max-h-72 overflow-y-auto space-y-2 p-1">
              {borrowCandidates.map(c => {
                const home = c.team ? normalizeTeamId(c.team) : 'flash';
                const teamDisp = getTeamDisplay(home, teamsList);
                const att = attendanceData[c.id];
                const alreadyLoanedHere = Boolean(att?.isLoaned && isSameTeam(att.loanedToTeam, selectedTeam));

                return (
                  <div 
                    key={c.id}
                    className="flex items-center justify-between gap-2 p-3 rounded-xl border border-zinc-200 hover:border-purple-300 hover:bg-purple-50/50 transition-all"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-zinc-900 leading-tight truncate">{c.name}</div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[11px] font-bold text-zinc-500 uppercase">{c.document}</span>
                        <span className="text-[11px] text-zinc-400">•</span>
                        <span className="text-[11px] font-black text-zinc-700">{teamDisp.icon} {teamDisp.name}</span>
                      </div>
                    </div>

                    {alreadyLoanedHere ? (
                      <span className="px-2.5 py-1.5 rounded-lg bg-emerald-100 text-emerald-800 text-xs font-black shrink-0">
                        ✓ Já nesta equipe
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          await toggleLoaned(c.id, true, selectedTeam);
                          setShowBorrowModal(false);
                        }}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-xs shadow-xs transition-all active:scale-95 cursor-pointer shrink-0 touch-manipulation"
                      >
                        Emprestar para cá
                      </button>
                    )}
                  </div>
                );
              })}

              {borrowCandidates.length === 0 && (
                <div className="p-6 text-center text-xs text-zinc-500">
                  Nenhum promotor de outra equipe disponível.
                </div>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-zinc-100 flex justify-end">
              <button
                type="button"
                onClick={() => setShowBorrowModal(false)}
                className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-zinc-700 bg-zinc-100 hover:bg-zinc-200 transition-colors cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Sheet for Configuring Worked Hours */}
      {hoursSheetPromoterId && (() => {
        const targetPromoter = promotersPool.find(p => p.id === hoursSheetPromoterId);
        if (!targetPromoter) return null;
        const parsedSheetHours = parseHoursString(sheetHoursInput) ?? 0;
        const sheetBonus = parsedSheetHours > 0 ? getSupervisorBonus(targetPromoter) : 0;
        const sheetPay = (parsedSheetHours * HOURLY_RATE) + sheetBonus;
        const quickHourOptions = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8];

        return (
          <div
            className="fixed inset-0 z-[60] md:hidden flex items-end bg-zinc-950/50 backdrop-blur-xs"
            onClick={() => setHoursSheetPromoterId(null)}
          >
            <div
              className="w-full bg-white rounded-t-3xl p-5 pb-7 shadow-2xl border-t border-zinc-200 space-y-4 max-h-[88vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-10 h-1.5 bg-zinc-300 rounded-full mx-auto -mt-1" />

              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-extrabold text-zinc-900 text-lg leading-tight truncate">
                    {targetPromoter.name}
                  </h3>
                  <p className="text-xs font-semibold text-zinc-500 mt-0.5">
                    Toque nas horas ou ajuste abaixo (R$ 20,00/h)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setHoursSheetPromoterId(null)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100"
                  aria-label="Fechar seleção de horas"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Live Value Preview */}
              <div className="flex items-center justify-between bg-zinc-50 border border-zinc-200 rounded-2xl px-4 py-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 block">Carga selecionada</span>
                  <span className="text-2xl font-black text-zinc-900 tabular-nums">
                    {parsedSheetHours === 0.5 ? '½h (30 min)' : `${formatHoursInputValue(parsedSheetHours)}h`}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 block">Valor da diária</span>
                  <span className="text-2xl font-black text-emerald-700 tabular-nums">
                    R$ {sheetPay.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              {/* 12 Large 1-Tap Hour Options */}
              <div className="grid grid-cols-4 gap-2">
                {quickHourOptions.map(opt => {
                  const isSelected = parsedSheetHours === opt;
                  const optPay = (opt * HOURLY_RATE) + (opt > 0 ? getSupervisorBonus(targetPromoter) : 0);
                  return (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setSheetHoursInput(formatHoursInputValue(opt))}
                      className={`min-h-[54px] px-1.5 py-2 rounded-xl border-2 flex flex-col items-center justify-center leading-tight transition-all active:scale-95 touch-manipulation ${
                        isSelected
                          ? 'bg-brand-dark text-brand-lime border-brand-dark shadow-sm'
                          : 'bg-white text-zinc-800 border-zinc-200 hover:border-zinc-400'
                      }`}
                    >
                      <span className="text-sm font-black tabular-nums">{opt === 0.5 ? '½h' : `${formatHoursInputValue(opt)}h`}</span>
                      <span className={`text-[10px] font-bold tabular-nums mt-0.5 ${isSelected ? 'text-brand-lime/90' : 'text-zinc-500'}`}>
                        R$ {optPay.toFixed(0)}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Fine-tune Stepper + Custom Decimal Input */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={parsedSheetHours <= 0}
                  onClick={() => {
                    const nextVal = Math.max(0, Number((parsedSheetHours - 0.5).toFixed(2)));
                    setSheetHoursInput(formatHoursInputValue(nextVal));
                  }}
                  className="h-12 w-[72px] shrink-0 rounded-xl border border-zinc-200 bg-zinc-50 active:scale-95 font-extrabold text-sm text-zinc-800 flex items-center justify-center disabled:opacity-40 touch-manipulation"
                >
                  -0,5h
                </button>
                <div className="relative flex-1 min-w-0">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={sheetHoursInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val !== '' && !/^[0-9]*[.,]?[0-9]*$/.test(val)) return;
                      setSheetHoursInput(val);
                    }}
                    placeholder="Ex: 4,5"
                    className="w-full h-12 bg-white border border-zinc-300 focus:border-indigo-500 rounded-xl pl-3 pr-8 text-lg font-black text-zinc-900 text-center tabular-nums focus:outline-none"
                    aria-label="Digite as horas trabalhadas"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-zinc-400 pointer-events-none">
                    h
                  </span>
                </div>
                <button
                  type="button"
                  disabled={parsedSheetHours >= 24}
                  onClick={() => {
                    const nextVal = Math.min(24, Number((parsedSheetHours + 0.5).toFixed(2)));
                    setSheetHoursInput(formatHoursInputValue(nextVal));
                  }}
                  className="h-12 w-[72px] shrink-0 rounded-xl border border-zinc-200 bg-zinc-50 active:scale-95 font-extrabold text-sm text-zinc-800 flex items-center justify-center disabled:opacity-40 touch-manipulation"
                >
                  +0,5h
                </button>
              </div>

              {/* Sticky Confirm CTA */}
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setHoursSheetPromoterId(null)}
                  className="min-h-[52px] px-4 rounded-2xl border border-zinc-200 bg-zinc-100 text-zinc-700 font-bold text-sm active:scale-95 touch-manipulation"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const finalHours = parseHoursString(sheetHoursInput);
                    if (finalHours !== null) {
                      setInputHours(prev => {
                        const next = { ...prev };
                        delete next[targetPromoter.id];
                        return next;
                      });
                      await updateWorkedHours(targetPromoter.id, finalHours);
                    }
                    setHoursSheetPromoterId(null);
                  }}
                  className="flex-1 min-h-[52px] px-4 rounded-2xl bg-brand-dark text-brand-lime font-extrabold text-sm flex items-center justify-center gap-2 shadow-lg active:scale-[0.98] transition-all touch-manipulation"
                >
                  <Check size={18} strokeWidth={2.75} />
                  <span>Confirmar {formatHoursInputValue(parsedSheetHours)}h · R$ {sheetPay.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

function StatusButton({ active, icon, activeColor, onClick, disabled, title }: { 
  active: boolean, 
  icon: React.ReactNode, 
  activeColor: 'green' | 'red' | 'yellow',
  onClick: () => void,
  disabled?: boolean,
  title?: string
}) {
  const colors = {
    green: active ? 'bg-brand-lime text-brand-dark border-brand-lime shadow-md shadow-brand-lime/20' : 'text-zinc-400 border-zinc-200 hover:border-brand-lime hover:text-brand-lime bg-white',
    red: active ? 'bg-red-600 text-white border-red-600 shadow-md shadow-red-100' : 'text-zinc-400 border-zinc-200 hover:border-red-600 hover:text-red-600 bg-white',
    yellow: active ? 'bg-amber-500 text-white border-amber-500 shadow-md shadow-amber-100' : 'text-zinc-400 border-zinc-200 hover:border-amber-500 hover:text-amber-500 bg-white',
  };

  return (
    <button 
      type="button"
      title={title}
      disabled={disabled}
      onClick={disabled ? undefined : onClick}
      className={`p-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border transition-all ${disabled ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer active:scale-95'} ${colors[activeColor]}`}
    >
      {icon}
    </button>
  );
}
