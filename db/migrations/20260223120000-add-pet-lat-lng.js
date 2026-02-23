module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('pets', 'latitude', {
      type: Sequelize.FLOAT,
      allowNull: true,
    });

    await queryInterface.addColumn('pets', 'longitude', {
      type: Sequelize.FLOAT,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('pets', 'longitude');
    await queryInterface.removeColumn('pets', 'latitude');
  },
};
