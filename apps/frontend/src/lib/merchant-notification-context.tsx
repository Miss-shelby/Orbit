'use client';

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import { notificationsApi } from './api-client';
import { useAuth } from './auth-context';

export interface MerchantNotification {
  id: string;
  title: string;
  message: string;
  event_type: string;
  metadata?: Record<string, any>;
  is_read: boolean;
  created_at: string;
  read_at?: string;
}

interface MerchantNotificationContextType {
  notifications: MerchantNotification[];
  unreadCount: number;
  isLoading: boolean;
  isDrawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  markAsRead: (notificationId: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  deleteNotification: (notificationId: string) => Promise<void>;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
}

const MerchantNotificationContext = createContext<MerchantNotificationContextType | undefined>(
  undefined
);

export function MerchantNotificationProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  const [notifications, setNotifications] = useState<MerchantNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const pollIntervalRef = useRef<NodeJS.Timeout>();

  const loadNotifications = useCallback(async (reset = false) => {
    if (!user?.id) return;

    setIsLoading(true);
    try {
      const currentOffset = reset ? 0 : offset;
      const response = await notificationsApi.listNotifications(user.id, 50, currentOffset);

      if (response.success && response.data) {
        setNotifications(reset ? response.data.notifications : (prev) => [
          ...prev,
          ...response.data.notifications,
        ]);
        setOffset(reset ? 50 : currentOffset + 50);
      }
    } catch (error) {
      console.error('Failed to load notifications:', error);
    } finally {
      setIsLoading(false);
    }
  }, [user?.id, offset]);

  const loadUnreadCount = useCallback(async () => {
    if (!user?.id) return;

    try {
      const response = await notificationsApi.getUnreadCount(user.id);
      if (response.success && response.data) {
        setUnreadCount(response.data.unread_count);
      }
    } catch (error) {
      console.error('Failed to load unread count:', error);
    }
  }, [user?.id]);

  // Load initial notifications
  useEffect(() => {
    if (user?.id) {
      loadNotifications(true);
      loadUnreadCount();
    }
  }, [user?.id]);

  // Poll for new notifications every 30 seconds
  useEffect(() => {
    if (!user?.id) return;

    pollIntervalRef.current = setInterval(() => {
      loadUnreadCount();
    }, 30000);

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
      }
    };
  }, [user?.id, loadUnreadCount]);

  const markAsRead = useCallback(
    async (notificationId: string) => {
      if (!user?.id) return;

      try {
        await notificationsApi.markAsRead(user.id, notificationId);
        setNotifications((prev) =>
          prev.map((notif) =>
            notif.id === notificationId ? { ...notif, is_read: true } : notif
          )
        );
        await loadUnreadCount();
      } catch (error) {
        console.error('Failed to mark notification as read:', error);
      }
    },
    [user?.id, loadUnreadCount]
  );

  const markAllAsRead = useCallback(async () => {
    if (!user?.id) return;

    try {
      await notificationsApi.markAsRead(user.id, undefined, true);
      setNotifications((prev) =>
        prev.map((notif) => ({ ...notif, is_read: true }))
      );
      setUnreadCount(0);
    } catch (error) {
      console.error('Failed to mark all as read:', error);
    }
  }, [user?.id]);

  const deleteNotification = useCallback(
    async (notificationId: string) => {
      if (!user?.id) return;

      try {
        await notificationsApi.deleteNotification(user.id, notificationId);
        setNotifications((prev) => prev.filter((notif) => notif.id !== notificationId));
        await loadUnreadCount();
      } catch (error) {
        console.error('Failed to delete notification:', error);
      }
    },
    [user?.id, loadUnreadCount]
  );

  const refresh = useCallback(async () => {
    if (user?.id) {
      await loadNotifications(true);
      await loadUnreadCount();
    }
  }, [user?.id, loadNotifications, loadUnreadCount]);

  const loadMore = useCallback(async () => {
    await loadNotifications(false);
  }, [loadNotifications]);

  const value: MerchantNotificationContextType = {
    notifications,
    unreadCount,
    isLoading,
    isDrawerOpen,
    openDrawer: () => setIsDrawerOpen(true),
    closeDrawer: () => setIsDrawerOpen(false),
    toggleDrawer: () => setIsDrawerOpen((prev) => !prev),
    markAsRead,
    markAllAsRead,
    deleteNotification,
    loadMore,
    refresh,
  };

  return (
    <MerchantNotificationContext.Provider value={value}>
      {children}
    </MerchantNotificationContext.Provider>
  );
}

export function useMerchantNotifications() {
  const context = useContext(MerchantNotificationContext);
  if (!context) {
    throw new Error('useMerchantNotifications must be used within MerchantNotificationProvider');
  }
  return context;
}
