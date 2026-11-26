/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Check, X, Clock, ArrowRightLeft, Users, Filter, CheckCircle2 } from 'lucide-react';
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

  const isSupervisor = userRole === 'supervisor';
  const promotersPool = useMemo(() => {
    return allPromoters && allPromoters.length > 0 ? allPromoters : promoters;
  }, [allPromoters, promoters]);

  useEffect(() => {
    setLoading(true);
    
    const unsubscribes = promotersPool.map(promoter => {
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
        handleFirestoreError(error, OperationType.LIST, `promoters/${promoter.id}/attendance`);
      });
    });

    return () => unsubscribes.forEach(unsub => unsub());
  }, [selectedDate, promotersPool]);

  const toggleStatus = async (promoterId: string, status: Attendance['status']) => {
    const existing = attendanceData[promoterId];
    const attendanceId = existing?.id || selectedDate;
    const docRef = doc(db, `promoters/${promoterId}/attendance`, attendanceId);
    const promoter = promoters.find(p => p.id === promoterId);

    const defaultHours = status === 'present' ? DEFAULT_HOURS : (status === 'half-day' ? 2.5 : 0);
    const targetHours = status === 'absent' 
      ? 0 
      : (existing?.workedHours !== undefined && existing?.workedHours > 0 ? existing.workedHours : defaultHours);
    const supervisorBonus = (status !== 'absent' && promoter?.isSupervisor) 
      ? (promoter.supervisorBonus ?? 30) 
      : 0;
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
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `promoters/${promoterId}/attendance`);
    }
  };

  const updateAttendanceField = async (promoterId: string, updates: Partial<Attendance>) => {
    const existing = attendanceData[promoterId];
    if (!existing) return;

    try {
      await updateDoc(doc(db, `promoters/${promoterId}/attendance`, existing.id), updates);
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
        const supervisorBonus = promoter?.isSupervisor ? (promoter.supervisorBonus ?? 30) : 0;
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
        const supervisorBonus = promoter?.isSupervisor ? (promoter.supervisorBonus ?? 30) : 0;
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
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `promoters/${promoterId}/attendance`);
    }
  };

  const updateWorkedHours = async (promoterId: string, hours: number) => {
    const existing = attendanceData[promoterId];
    const attendanceId = existing?.id || selectedDate;
    const docRef = doc(db, `promoters/${promoterId}/attendance`, attendanceId);
    const promoter = promoters.find(p => p.id === promoterId);

    const cleanHours = Math.max(0, Math.min(24, isNaN(hours) ? 0 : hours));
    const calculatedStatus: Attendance['status'] = cleanHours >= DEFAULT_HOURS 
      ? 'present' 
      : (cleanHours > 0 ? 'half-day' : 'absent');
    const supervisorBonus = (calculatedStatus !== 'absent' && promoter?.isSupervisor) 
      ? (promoter.supervisorBonus ?? 30) 
      : 0;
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
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `promoters/${promoterId}/attendance`);
    }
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
          const h = att.workedHours !== undefined ? att.workedHours : (att.status === 'present' ? DEFAULT_HOURS : (att.status === 'half-day' ? 2.5 : 0));
          totalHours += h;

          const supervisorDailyBonus = (att.status !== 'absent' && p.isSupervisor) ? (p.supervisorBonus ?? 30) : 0;
          const pay = att.status === 'absent'
            ? 0
            : (att.dailyRate !== undefined && Number(att.dailyRate) > 0 
                ? Number(att.dailyRate) 
                : ((att.workedHours !== undefined ? Number(att.workedHours) : h) * HOURLY_RATE + supervisorDailyBonus));
          totalAmount += pay;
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

        // 2. Search query filter
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          const matchName = p.name?.toLowerCase().includes(q);
          const matchDoc = p.document?.toLowerCase().includes(q);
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
  }, [promotersPool, attendanceData, selectedTeam, searchQuery, filterLoanedMode]);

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
      <div className="p-6 border-b border-zinc-100 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-zinc-100 rounded-xl text-zinc-600">
            <Calendar size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-zinc-900 tracking-tight">
                {isSupervisor ? 'Controle de Presença da Equipe' : 'Registro de Presença e Controle Financeiro'}
              </h2>
              {isSupervisor && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-blue-100 text-blue-800">
                  Visão do Supervisor
                </span>
              )}
            </div>
            <p className="text-xs font-bold text-indigo-600 mt-0.5">
              {getDayOfWeek(selectedDate)}, {new Date(selectedDate + 'T00:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })}
            </p>
          </div>
        </div>
        
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 bg-zinc-50 p-1 rounded-xl border border-zinc-200">
            <button onClick={() => moveDate(-1)} className="p-1.5 hover:bg-white hover:shadow-sm rounded-lg text-zinc-600 transition-all" title="Dia anterior">
              <ChevronLeft size={20} />
            </button>
            <div className="px-2 py-1 text-sm font-extrabold text-zinc-900 tabular-nums flex items-center gap-1">
              <input 
                type="date"
                value={selectedDate}
                onChange={e => e.target.value && setSelectedDate(e.target.value)}
                className="bg-transparent focus:outline-none cursor-pointer font-bold text-sm text-zinc-800"
              />
            </div>
            <button onClick={() => moveDate(1)} className="p-1.5 hover:bg-white hover:shadow-sm rounded-lg text-zinc-600 transition-all" title="Próximo dia">
              <ChevronRight size={20} />
            </button>
          </div>

          <button
            onClick={() => setSelectedDate(formatDate(new Date()))}
            className={`px-3 py-1.5 text-xs font-bold rounded-xl transition-all border ${
              selectedDate === formatDate(new Date())
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                : 'text-indigo-600 hover:bg-indigo-50 border-indigo-200'
            }`}
            title={selectedDate === formatDate(new Date()) ? 'Data de hoje selecionada' : 'Ir para a data de hoje'}
          >
            {selectedDate === formatDate(new Date()) ? 'Hoje' : 'Ir para Hoje'}
          </button>
        </div>
      </div>

      {/* Summary KPI Bar */}
      <div className="px-6 py-3 bg-zinc-50 border-b border-zinc-100 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            <span className="text-zinc-600">Presentes:</span>
            <strong className="text-zinc-900">{dayStats.present}</strong>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
            <span className="text-zinc-600">Meio Período:</span>
            <strong className="text-zinc-900">{dayStats.halfDay}</strong>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500" />
            <span className="text-zinc-600">Faltas:</span>
            <strong className="text-zinc-900">{dayStats.absent}</strong>
          </div>
          <div className="flex items-center gap-1.5 pl-2 border-l border-zinc-200">
            <Clock size={14} className="text-zinc-400" />
            <span className="text-zinc-600">Horas Totais:</span>
            <strong className="text-zinc-900 font-bold">{Number(dayStats.totalHours.toFixed(1)).toLocaleString('pt-BR')}h</strong>
          </div>
          <div className="flex items-center gap-1.5 pl-2 border-l border-zinc-200">
            <span className="text-emerald-600 font-black">R$</span>
            <span className="text-zinc-600">Total Diárias:</span>
            <strong className="text-emerald-700 font-black bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
              R$ {dayStats.totalAmount.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </strong>
          </div>
          <div className="flex items-center gap-1.5 pl-2 border-l border-zinc-200">
            <span className="w-2.5 h-2.5 rounded-full bg-purple-500" />
            <span className="text-zinc-600">Emprestados:</span>
            <strong className={`px-2 py-0.5 rounded-lg font-black ${dayStats.loanedTotal > 0 ? 'bg-purple-100 text-purple-900 border border-purple-200' : 'text-zinc-900'}`}>
              {dayStats.loanedTotal}
            </strong>
          </div>
        </div>

        {/* Loan Filter & Borrow Quick Action */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-0.5 bg-zinc-200/60 rounded-xl border border-zinc-200 text-xs">
            <button
              type="button"
              onClick={() => setFilterLoanedMode('all')}
              className={`px-2.5 py-1 rounded-lg font-bold transition-all ${filterLoanedMode === 'all' ? 'bg-white text-zinc-900 shadow-2xs' : 'text-zinc-600 hover:text-zinc-900'}`}
            >
              Todos
            </button>
            {dayStats.loanedIn > 0 && (
              <button
                type="button"
                onClick={() => setFilterLoanedMode('loaned-in')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-all flex items-center gap-1 ${filterLoanedMode === 'loaned-in' ? 'bg-emerald-600 text-white shadow-2xs' : 'text-emerald-700 hover:text-emerald-900'}`}
                title="Promotores de outros times emprestados para esta equipe"
              >
                <span>🌟 Recebidos</span>
                <span className="px-1 rounded-full text-[10px] bg-emerald-700 text-white font-extrabold">{dayStats.loanedIn}</span>
              </button>
            )}
            {dayStats.loanedOut > 0 && (
              <button
                type="button"
                onClick={() => setFilterLoanedMode('loaned-out')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-all flex items-center gap-1 ${filterLoanedMode === 'loaned-out' ? 'bg-purple-600 text-white shadow-2xs' : 'text-purple-700 hover:text-purple-900'}`}
                title="Promotores desta equipe emprestados para outros times"
              >
                <span>✈️ Enviados</span>
                <span className="px-1 rounded-full text-[10px] bg-purple-700 text-white font-extrabold">{dayStats.loanedOut}</span>
              </button>
            )}
            {dayStats.loanedTotal > 0 && (
              <button
                type="button"
                onClick={() => setFilterLoanedMode('only-loaned')}
                className={`px-2.5 py-1 rounded-lg font-bold transition-all flex items-center gap-1 ${filterLoanedMode === 'only-loaned' ? 'bg-purple-700 text-white shadow-2xs' : 'text-zinc-600 hover:text-purple-700'}`}
              >
                <span>Emprestados</span>
                <span className="px-1 rounded-full text-[10px] bg-purple-100 text-purple-800 font-extrabold">{dayStats.loanedTotal}</span>
              </button>
            )}
          </div>

          {/* Quick button to borrow from another team */}
          {selectedTeam && selectedTeam !== 'all' && !readOnly && (
            <button
              type="button"
              onClick={() => setShowBorrowModal(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs shadow-xs transition-all active:scale-95 cursor-pointer"
              title="Trazer promotor de outra equipe para trabalhar nesta equipe hoje"
            >
              <ArrowRightLeft size={13} />
              <span>+ Trazer Emprestado</span>
            </button>
          )}
        </div>
      </div>

      {/* Supervisor Helper Banner */}
      {isSupervisor && (
        <div className="px-6 py-2.5 bg-blue-50/80 border-b border-blue-100 flex flex-wrap items-center justify-between gap-3 text-xs text-blue-900 font-medium">
          <div className="flex items-center gap-2">
            <span className="text-base">📋</span>
            <span>
              <strong>Painel do Supervisor:</strong> Valor fixado em <strong>R$ 20,00 por hora</strong>. Cálculo exato por tempo trabalhado (ex: <strong>metade de uma hora (30m) = R$ 10,00</strong>; 2,5h = R$ 50,00; 5h = R$ 100,00).
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-extrabold text-amber-900 bg-amber-100 px-2.5 py-0.5 rounded-full border border-amber-200 shrink-0">
              ½h (30 min) = R$ 10,00
            </span>
            <span className="text-[11px] font-extrabold text-emerald-800 bg-emerald-100 px-2.5 py-0.5 rounded-full border border-emerald-200 shrink-0">
              Taxa: R$ 20,00/h
            </span>
            <span className="text-[11px] font-bold text-blue-700 bg-white px-2 py-0.5 rounded-full border border-blue-200 shrink-0 shadow-2xs">
              ✓ Salvamento Automático
            </span>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto">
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
              const currentHoursDisplay = rawInput !== undefined
                ? rawInput
                : (attendance 
                    ? (attendance.workedHours !== undefined 
                        ? String(attendance.workedHours) 
                        : (attendance.status === 'present' ? '5' : (attendance.status === 'half-day' ? '2.5' : '0')))
                    : '');

              const parsedInput = rawInput !== undefined && rawInput !== '' 
                ? parseFloat(rawInput.replace(',', '.')) 
                : null;
              const effectiveHours = parsedInput !== null && !isNaN(parsedInput)
                ? parsedInput
                : (attendance 
                    ? (attendance.workedHours !== undefined 
                        ? attendance.workedHours 
                        : (attendance.status === 'present' ? DEFAULT_HOURS : (attendance.status === 'half-day' ? 2.5 : 0)))
                    : null);

              const supervisorDailyBonus = (attendance?.status !== 'absent' && promoter.isSupervisor) ? (promoter.supervisorBonus ?? 30) : 0;
              const calculatedPay = attendance?.status === 'absent'
                ? 0
                : (attendance?.dailyRate !== undefined && Number(attendance.dailyRate) > 0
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
                        {promoter.name.charAt(0).toUpperCase()}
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
                              <span>⭐</span> Supervisora (+R$ {(promoter.supervisorBonus ?? 30).toFixed(2)})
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
                          type="number"
                          min="0"
                          max="24"
                          step="0.5"
                          disabled={readOnly}
                          value={currentHoursDisplay}
                          placeholder={attendance ? '5' : '0'}
                          onChange={(e) => {
                            const val = e.target.value;
                            setInputHours(prev => ({ ...prev, [promoter.id]: val }));
                            const num = parseFloat(val.replace(',', '.'));
                            if (!isNaN(num)) {
                              updateWorkedHours(promoter.id, num);
                            }
                          }}
                          onBlur={() => {
                            setInputHours(prev => {
                              const next = { ...prev };
                              delete next[promoter.id];
                              return next;
                            });
                          }}
                          className="w-16 bg-zinc-50 border border-zinc-200 hover:border-zinc-300 focus:border-indigo-500 focus:bg-white rounded-xl px-2 py-1.5 text-xs font-bold text-zinc-900 text-center focus:outline-none transition-all disabled:opacity-50"
                          title="Digite as horas trabalhadas (ex: 0.5 para meia hora, 1, 2.5, 5)"
                        />
                        <span className="text-xs font-bold text-zinc-400">h</span>
                      </div>

                      {/* Quick Presets for Common Shifts */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => {
                            setInputHours(prev => ({ ...prev, [promoter.id]: '0.5' }));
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
                            setInputHours(prev => ({ ...prev, [promoter.id]: '2.5' }));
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
                            setInputHours(prev => ({ ...prev, [promoter.id]: '5' }));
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
                          {effectiveHours === 0.5 ? '½h (30 min) × R$ 20,00' : `${String(effectiveHours).replace('.', ',')}h × R$ 20,00`}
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
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/50 backdrop-blur-xs">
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
                className="p-1 rounded-lg text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <p className="text-xs text-zinc-600 mb-3">
              Selecione abaixo um promotor de outra equipe para trabalhar nesta equipe hoje. Ele será marcado como presente e contabilizado para esta equipe:
            </p>

            <div className="max-h-72 overflow-y-auto space-y-1.5 p-1">
              {borrowCandidates.map(c => {
                const home = c.team ? normalizeTeamId(c.team) : 'flash';
                const teamDisp = getTeamDisplay(home, teamsList);
                const att = attendanceData[c.id];
                const alreadyLoanedHere = Boolean(att?.isLoaned && isSameTeam(att.loanedToTeam, selectedTeam));

                return (
                  <div 
                    key={c.id}
                    className="flex items-center justify-between p-2.5 rounded-xl border border-zinc-200 hover:border-purple-300 hover:bg-purple-50/50 transition-all"
                  >
                    <div>
                      <div className="font-bold text-xs text-zinc-900 leading-tight">{c.name}</div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[10px] font-bold text-zinc-500 uppercase">{c.document}</span>
                        <span className="text-[10px] text-zinc-400">•</span>
                        <span className="text-[10px] font-black text-zinc-700">{teamDisp.icon} {teamDisp.name}</span>
                      </div>
                    </div>

                    {alreadyLoanedHere ? (
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-[10px] font-black">
                        ✓ Já nesta equipe
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          await toggleLoaned(c.id, true, selectedTeam);
                          setShowBorrowModal(false);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-xs shadow-xs transition-all active:scale-95 cursor-pointer"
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
                className="px-4 py-2 rounded-xl text-xs font-bold text-zinc-600 hover:bg-zinc-100 transition-colors cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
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
      className={`p-2 rounded-lg border transition-all ${disabled ? 'opacity-55 cursor-not-allowed' : ''} ${colors[activeColor]}`}
    >
      {icon}
    </button>
  );
}
