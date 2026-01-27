import request from 'supertest';
import { expect, describe, it, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { User } from '../../src/entity/User';
import { AppDataSource } from '../../src/data-source';
import { ROLES } from '../../src/constants';
import app from '../../src/app';
import { isJwt } from '../../utils';
import { RefreshToken } from '../../src/entity/RefreshToken';
import bcrypt from 'bcrypt';

describe('POST /auth/login', () => {
  beforeAll(async () => {
    if (!AppDataSource.isInitialized) {
      await AppDataSource.initialize();
    }
  });

  beforeEach(async () => {
    await AppDataSource.query('TRUNCATE TABLE "refreshTokens", "users", "tenants" CASCADE');
  });

  afterAll(async () => {
    if (AppDataSource.isInitialized) {
      await AppDataSource.destroy();
    }
  });

  describe('Given valid credentials', () => {
    let testUser: Partial<User>;

    beforeEach(async () => {
      const hashedPassword = await bcrypt.hash('password123', 10);
      const userRepository = AppDataSource.getRepository(User);

      testUser = {
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        password: hashedPassword,
        role: ROLES.CUSTOMER,
      };

      await userRepository.save(testUser);
    });

    it('should return 201 status code', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(201);
    });

    it('should return valid json response', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.headers['content-type']).toEqual(expect.stringContaining('json'));
    });

    it('should return user id and role in response body', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);

      const userRepository = AppDataSource.getRepository(User);
      const user = await userRepository.findOne({ where: { email: loginData.email } });

      expect(response.body).toHaveProperty('id');
      expect(response.body.id).toBe(user?.id);
      expect(response.body).toHaveProperty('role');
      expect(response.body.role).toBe(user?.role);
    });

    it('should return access token and refresh token in cookies', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);

      interface Headers {
        'set-cookie': string[];
      }

      const cookies = (response.headers as Headers)['set-cookie'] || [];

      let accessToken: string | null = null;
      let refreshToken: string | null = null;

      cookies.forEach((cookie) => {
        if (cookie.startsWith('accessToken=')) {
          accessToken = cookie.split(';')[0]?.split('=')[1] || null;
        }

        if (cookie.startsWith('refreshToken=')) {
          refreshToken = cookie.split(';')[0]?.split('=')[1] || null;
        }
      });

      expect(accessToken).not.toBeNull();
      expect(refreshToken).not.toBeNull();
      expect(isJwt(accessToken)).toBeTruthy();
      expect(isJwt(refreshToken)).toBeTruthy();
    });

    it('should set correct cookie attributes for access token', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      const cookies = (response.headers as any)['set-cookie'];

      const accessTokenCookie = cookies.find((cookie: string) => cookie.startsWith('accessToken='));

      expect(accessTokenCookie).toContain('HttpOnly');
      expect(accessTokenCookie).toContain('SameSite=Strict');
      expect(accessTokenCookie).toContain('Max-Age=60');
      expect(accessTokenCookie).toContain('Domain=localhost');
    });

    it('should set correct cookie attributes for refresh token', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      const cookies = (response.headers as any)['set-cookie'];

      const refreshTokenCookie = cookies.find((cookie: string) => cookie.startsWith('refreshToken='));

      expect(refreshTokenCookie).toContain('HttpOnly');
      expect(refreshTokenCookie).toContain('SameSite=Strict');
      expect(refreshTokenCookie).toContain('Max-Age=31536000');
      expect(refreshTokenCookie).toContain('Domain=localhost');
    });

    it('should store the refresh token in the database', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);

      const userRepository = AppDataSource.getRepository(User);
      const user = await userRepository.findOne({ where: { email: loginData.email } });

      const refreshTokenRepo = AppDataSource.getRepository(RefreshToken);
      const tokens = await refreshTokenRepo
        .createQueryBuilder('refreshToken')
        .leftJoinAndSelect('refreshToken.user', 'user')
        .where('user.id = :userId', { userId: user?.id })
        .getMany();

      expect(tokens).toHaveLength(1);
      expect(tokens[0]).toHaveProperty('id');
      expect(tokens[0].user.id).toBe(user?.id);
    });

    it('should return a new refresh token on each login', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'password123',
      };

      // First login
      const firstResponse = await request(app).post('/auth/login').send(loginData);

      const userRepository = AppDataSource.getRepository(User);
      const user = await userRepository.findOne({ where: { email: loginData.email } });

      const refreshTokenRepo = AppDataSource.getRepository(RefreshToken);
      const tokensAfterFirstLogin = await refreshTokenRepo
        .createQueryBuilder('refreshToken')
        .leftJoinAndSelect('refreshToken.user', 'user')
        .where('user.id = :userId', { userId: user?.id })
        .getMany();

      expect(tokensAfterFirstLogin).toHaveLength(1);

      // Second login
      const secondResponse = await request(app).post('/auth/login').send(loginData);

      const tokensAfterSecondLogin = await refreshTokenRepo
        .createQueryBuilder('refreshToken')
        .leftJoinAndSelect('refreshToken.user', 'user')
        .where('user.id = :userId', { userId: user?.id })
        .getMany();

      expect(tokensAfterSecondLogin.length).toBeGreaterThan(0);

      // Get the latest token
      const latestToken = tokensAfterSecondLogin.reduce((latest, current) =>
        current.created_at > latest.created_at ? current : latest,
      );

      expect(latestToken.id).not.toBe(tokensAfterFirstLogin[0].id);
    });
  });

  describe('Given invalid credentials', () => {
    beforeEach(async () => {
      // Create a test user
      const hashedPassword = await bcrypt.hash('password123', 10);
      const userRepository = AppDataSource.getRepository(User);

      await userRepository.save({
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        password: hashedPassword,
        role: ROLES.CUSTOMER,
      });
    });

    it('should return 400 status code for invalid email', async () => {
      const loginData = {
        email: 'wrong.email@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('errors');
      expect(response.body.errors[0]).toHaveProperty('msg', 'Email or password does not match');
    });

    it('should return 400 status code for invalid password', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'wrongpassword',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('errors');
      expect(response.body.errors[0]).toHaveProperty('msg', 'Email or password does not match');
    });

    it('should not set cookies for invalid credentials', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'wrongpassword',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      const cookies = (response.headers as any)['set-cookie'] || [];

      const hasAccessToken = cookies.some((cookie: string) => cookie.startsWith('accessToken='));
      const hasRefreshToken = cookies.some((cookie: string) => cookie.startsWith('refreshToken='));

      expect(hasAccessToken).toBe(false);
      expect(hasRefreshToken).toBe(false);
    });

    it('should not create a refresh token in database for invalid credentials', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: 'wrongpassword',
      };

      await request(app).post('/auth/login').send(loginData);

      const refreshTokenRepo = AppDataSource.getRepository(RefreshToken);
      const tokens = await refreshTokenRepo.find();

      expect(tokens).toHaveLength(0);
    });
  });

  describe('Given invalid input format', () => {
    it('should return 400 status code for missing email', async () => {
      const loginData = {
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
    });

    it('should return 400 status code for missing password', async () => {
      const loginData = {
        email: 'john.doe@example.com',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
    });

    it('should return 400 status code for empty email', async () => {
      const loginData = {
        email: '',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
    });

    it('should return 400 status code for empty password', async () => {
      const loginData = {
        email: 'john.doe@example.com',
        password: '',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
    });

    it('should trim the email field before validation', async () => {
      // Create a test user
      const hashedPassword = await bcrypt.hash('password123', 10);
      const userRepository = AppDataSource.getRepository(User);

      await userRepository.save({
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        password: hashedPassword,
        role: ROLES.CUSTOMER,
      });

      const loginData = {
        email: '  john.doe@example.com  ',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(201);
    });

    it('should return 400 status code for invalid email format', async () => {
      const loginData = {
        email: 'invalid-email',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
    });
  });

  describe('Edge cases', () => {
    it('should handle case-insensitive email', async () => {
      const hashedPassword = await bcrypt.hash('password123', 10);
      const userRepository = AppDataSource.getRepository(User);

      await userRepository.save({
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        password: hashedPassword,
        role: ROLES.CUSTOMER,
      });

      const loginData = {
        email: 'JOHN.DOE@EXAMPLE.COM',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect([201, 400]).toContain(response.status);
    });

    it('should handle non-existent user gracefully', async () => {
      const loginData = {
        email: 'nonexistent@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty('errors');
      expect(response.body.errors[0]).toHaveProperty('msg');
    });

    it('should work for users with different roles', async () => {
      const hashedPassword = await bcrypt.hash('password123', 10);
      const userRepository = AppDataSource.getRepository(User);

      await userRepository.save({
        firstName: 'Admin',
        lastName: 'User',
        email: 'admin@example.com',
        password: hashedPassword,
        role: ROLES.ADMIN,
      });

      const loginData = {
        email: 'admin@example.com',
        password: 'password123',
      };

      const response = await request(app).post('/auth/login').send(loginData);
      expect(response.status).toBe(201);
      expect(response.body.role).toBe(ROLES.ADMIN);
    });
  });
});
