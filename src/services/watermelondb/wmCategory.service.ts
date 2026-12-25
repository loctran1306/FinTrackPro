import { accountDatabase, database } from '@/models';
import Category from '@/models/Category';
import { syncData } from '@/services/sync/syncDataSupabase';
import { Q } from '@nozbe/watermelondb';
import { map, Observable, of } from 'rxjs';
import { v4 as uuidv4 } from 'uuid';

export const observeCategories = (userId: string): Observable<Category[]> => {
  return database.collections
    .get<Category>('categories')
    .query(Q.where('user_id', userId), Q.sortBy('name', Q.asc))
    .observeWithColumns(['name', 'icon', 'color']);
};

export const observeIdCategoryInstallment = (
  userId: string,
): Observable<string | null> => {
  if (!userId) return of(null);
  return database.collections
    .get<Category>('categories')
    .query(Q.where('name', Q.like('%Trả góp%')), Q.where('user_id', userId))
    .observeWithColumns(['id'])
    .pipe(map(categories => categories[0]?.id ?? null));
};

// THÊM DANH MỤC
export const createCategory = async (data: {
  name: string;
  icon: string;
  color: string;
  userId: string;
  limit?: number;
}) => {
  const db = accountDatabase(data.userId);
  await db.write(async () => {
    await db.get<Category>('categories').create(c => {
      c._raw.id = uuidv4();
      c.name = data.name;
      c.icon = data.icon;
      c.color = data.color;
      c.userId = data.userId;
      if (data.limit !== undefined) c.limit = data.limit;
    });
  });
  syncData().catch(console.error);
};

// CẬP NHẬT DANH MỤC
export const updateCategory = async (
  category: Category,
  updates: Partial<{
    name: string;
    icon: string;
    color: string;
    limit: number;
  }>,
) => {
  const db = accountDatabase(category.userId);
  await db.write(async () => {
    await category.update(c => {
      if (updates.name !== undefined) c.name = updates.name;
      if (updates.icon !== undefined) c.icon = updates.icon;
      if (updates.color !== undefined) c.color = updates.color;
      if (updates.limit !== undefined) c.limit = updates.limit;
    });
  });
  syncData().catch(console.error);
};

// XÓA DANH MỤC (Soft Delete)
export const deleteCategory = async (
  category: Category,
): Promise<Category | null> => {
  const db = accountDatabase(category.userId);
  // Kiểm tra xem có giao dịch nào liên quan không
  const relatedTransactions = await db.collections
    .get('transactions')
    .query(
      Q.where('category_id', category.id),
      Q.where('user_id', category.userId),
      Q.where('deleted_at', null),
    )
    .fetchCount();

  if (relatedTransactions > 0) {
    return null;
  }

  const result = await db.write(async () => {
    await category.markAsDeleted();
    return category;
  });
  syncData().catch(console.error);
  return result;
};
