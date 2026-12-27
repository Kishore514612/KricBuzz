import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service';

export interface UserRow extends QueryResultRow {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
  password_hash?: string;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(JwtService) private readonly jwt: JwtService,
  ) {}

  async signup(input: {
    email: string;
    password: string;
    name: string;
  }): Promise<{ token: string; user: Omit<UserRow, 'password_hash'> }> {
    this.validatePassword(input.password);
    const email = input.email.trim().toLowerCase();
    const passwordHash = await hash(input.password, 12);
    try {
      const result = await this.database.query<UserRow>(
        `INSERT INTO app_user (id, email, name, password_hash, role)
         VALUES ($1, $2, $3, $4, 'fan')
         RETURNING id, email, name, role`,
        [randomUUID(), email, input.name.trim(), passwordHash],
      );
      return this.issue(result.rows[0]);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === '23505'
      ) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  async login(input: {
    email: string;
    password: string;
  }): Promise<{ token: string; user: Omit<UserRow, 'password_hash'> }> {
    this.validatePassword(input.password);
    const result = await this.database.query<UserRow>(
      `SELECT id, email, name, role, password_hash
       FROM app_user WHERE lower(email) = lower($1)`,
      [input.email.trim()],
    );
    const user = result.rows[0];
    if (!user || !(await compare(input.password, user.password_hash ?? ''))) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const { password_hash: _passwordHash, ...safeUser } = user;
    return this.issue(safeUser);
  }

  private issue(
    user: Omit<UserRow, 'password_hash'>,
  ): { token: string; user: Omit<UserRow, 'password_hash'> } {
    const token = this.jwt.sign(
      { id: user.id, role: user.role, name: user.name },
      { expiresIn: '24h' },
    );
    return { token, user };
  }

  private validatePassword(password: string): void {
    if (Buffer.byteLength(password, 'utf8') > 72) {
      throw new BadRequestException('Password must not exceed 72 UTF-8 bytes');
    }
  }
}
